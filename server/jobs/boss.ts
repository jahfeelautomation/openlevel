import { PgBoss } from 'pg-boss'
import { type AgentReplyDeps, type AgentReplyPayload, handleAgentReply } from './agent-reply'
import { type CallFollowUpDeps, type WordsToRead, suggestFollowUp } from './call-follow-up'
import {
  type QueuedWorkflowEvent,
  type WorkflowEvent,
  dispatchWorkflowEvent,
} from './workflow-dispatcher'
import type { WorkflowRunnerDeps } from './workflow-runner'

export const AGENT_REPLY_QUEUE = 'agent.reply.dispatch'
export const WORKFLOW_DISPATCH_QUEUE = 'workflow.dispatch'
/** Alerts to people's phones and bells. Separate, so a slow push service never holds up automations. */
export const NOTIFY_QUEUE = 'notify.deliver'
/** Reads an ended call, or a conversation that went quiet, and suggests a note and next step. */
export const CALL_FOLLOW_UP_QUEUE = 'call.follow-up'

// Where a job lands once it has exhausted every retry. pg-boss copies the failed
// job's payload here instead of letting it vanish, so a reply or automation that
// could not be delivered is preserved for an operator to inspect and requeue —
// the opposite of GoHighLevel quietly dropping a failed AI action.
export const AGENT_REPLY_DLQ = 'agent.reply.dead'
export const WORKFLOW_DISPATCH_DLQ = 'workflow.dispatch.dead'
export const NOTIFY_DLQ = 'notify.dead'
export const CALL_FOLLOW_UP_DLQ = 'call.follow-up.dead'

/**
 * Retry policy for jobs that call out to a flaky dependency — the Anthropic API,
 * Chatwoot, our own database. pg-boss defaults to retryLimit 2 with retryDelay 0,
 * i.e. an *immediate* retry. That is exactly wrong for a 429 (rate limited) or 529
 * (overloaded) from the model API: an instant retry re-hits the same limit within
 * milliseconds and burns both attempts, so a momentary hiccup loses the customer's
 * reply. Exponential backoff with jitter (retryBackoff) spaces the attempts out so
 * a transient blip recovers; retryDelayMax caps the wait so a reply is never
 * delayed by more than a few minutes; and the queue's dead-letter target keeps the
 * payload if every attempt still fails.
 */
export const RESILIENT_RETRY = {
  retryLimit: 4,
  retryDelay: 5,
  retryBackoff: true,
  retryDelayMax: 300,
} as const

// One job per fetch. With a batch, a single throw fails the whole batch in
// pg-boss; at batchSize 1 a throw fails *only* that job, which then retries with
// the backoff policy above and never takes its neighbours down with it. Kept
// explicit so the invariant cannot silently drift if a default changes.
export const SINGLE_JOB = { batchSize: 1 } as const

/**
 * Work a queue one job per fetch (SINGLE_JOB), and while there is a backlog fetch the next job straight away.
 * pg-boss waits its polling interval (2 seconds) after every fetch, so at one job per fetch each queue ran at
 * most about 30 jobs a minute: a bulk tag of 500 contacts held every automation and alert behind it for over
 * 15 minutes (seen live: a burst of 20 events made the last one wait 34 seconds). Asking our own worker to
 * skip the wait whenever it has just taken a job drains a backlog at the speed of the work, while an idle
 * queue still polls every 2 seconds. Order and one-job-per-fetch failure isolation are unchanged.
 */
export async function workEachJob<T>(
  boss: Pick<PgBoss, 'work' | 'notifyWorker'>,
  queue: string,
  handle: (job: { id: string; data: T }) => Promise<unknown>,
): Promise<string> {
  // A let, not a const: a job arriving before work() returns (it cannot, as that needs a database fetch) would then
  // only miss one skip instead of throwing.
  let workerId: string | undefined
  workerId = await boss.work<T>(queue, SINGLE_JOB, async (jobs) => {
    // A job was fetched, so more may be waiting: skip the poll wait after this one, whether it succeeds or throws.
    if (workerId) boss.notifyWorker(workerId)
    for (const job of jobs) await handle(job)
  })
  return workerId
}

/**
 * Create every queue this app uses, each with its durability policy. The
 * dead-letter queues are created first because a queue's `deadLetter` must name a
 * queue that already exists. Split out from `startBoss` so the wiring (does the
 * backoff policy actually reach createQueue?) is unit-testable against a fake boss.
 */
export async function ensureQueues(boss: Pick<PgBoss, 'createQueue'>): Promise<void> {
  await boss.createQueue(AGENT_REPLY_DLQ)
  await boss.createQueue(WORKFLOW_DISPATCH_DLQ)
  await boss.createQueue(NOTIFY_DLQ)
  await boss.createQueue(CALL_FOLLOW_UP_DLQ)
  await boss.createQueue(AGENT_REPLY_QUEUE, { ...RESILIENT_RETRY, deadLetter: AGENT_REPLY_DLQ })
  await boss.createQueue(WORKFLOW_DISPATCH_QUEUE, { ...RESILIENT_RETRY, deadLetter: WORKFLOW_DISPATCH_DLQ })
  await boss.createQueue(NOTIFY_QUEUE, { ...RESILIENT_RETRY, deadLetter: NOTIFY_DLQ })
  await boss.createQueue(CALL_FOLLOW_UP_QUEUE, { ...RESILIENT_RETRY, deadLetter: CALL_FOLLOW_UP_DLQ })
}

/** Start pg-boss against DATABASE_URL and ensure our queues exist. */
export async function startBoss(connectionString: string): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString })
  await boss.start()
  await ensureQueues(boss)
  return boss
}

/** Register the worker that runs handleAgentReply for each queued job. A throw
 *  from the handler (a model/DB failure) fails just this one job, which pg-boss
 *  then retries with backoff; handleAgentReply turns its *expected* dead ends
 *  (no key, unknown location) into a `skipped` return so they complete cleanly
 *  rather than burning retries. */
export async function registerAgentReplyWorker(boss: PgBoss, deps: AgentReplyDeps): Promise<void> {
  await workEachJob<AgentReplyPayload>(boss, AGENT_REPLY_QUEUE, (job) => handleAgentReply(deps, job.data))
}

/** Enqueue an agent-reply job — called by the webhook's onInbound hook. */
export async function enqueueAgentReply(boss: PgBoss, payload: AgentReplyPayload): Promise<void> {
  await boss.send(AGENT_REPLY_QUEUE, payload)
}

export async function registerCallFollowUpWorker(boss: PgBoss, deps: CallFollowUpDeps): Promise<void> {
  await workEachJob<WordsToRead>(boss, CALL_FOLLOW_UP_QUEUE, (job) => suggestFollowUp(deps, job.data))
}

/** People write in several short messages, so a conversation is read once the customer has been quiet this long. */
const QUIET_SECONDS = 600

export async function enqueueCallFollowUp(boss: Pick<PgBoss, 'send'>, words: WordsToRead): Promise<void> {
  await boss.send(CALL_FOLLOW_UP_QUEUE, words, { startAfter: 'callId' in words ? 0 : QUIET_SECONDS })
}

/**
 * Register the worker that fans a workflow event out to its live workflows. Each
 * job runs `dispatchWorkflowEvent`, which starts one run per matching workflow.
 * The event carries its own key, so a retry, a second copy or a dead-letter copy
 * queued again never starts the same workflow twice. Jobs queued before events had
 * keys use the job id, which only covers retries. Once a run is saved, the sweeper
 * (workflow-sweeper.ts) handles its waits and retries, not pg-boss.
 */
export async function registerWorkflowDispatchWorker(
  boss: PgBoss,
  deps: WorkflowRunnerDeps,
): Promise<void> {
  await workEachJob<QueuedWorkflowEvent>(boss, WORKFLOW_DISPATCH_QUEUE, (job) =>
    dispatchWorkflowEvent(deps, job.data, { eventKey: job.id }),
  )
}

/** Enqueue a workflow event — called by routes/webhooks when a trigger fires. */
export async function enqueueWorkflowEvent(boss: Pick<PgBoss, 'send'>, event: WorkflowEvent): Promise<void> {
  await boss.send(WORKFLOW_DISPATCH_QUEUE, event)
}

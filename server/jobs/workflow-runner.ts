import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { renderTemplate } from '../lib/merge-fields'
import { type Contact, ContactsRepo } from '../repos/contacts-repo'
import { CustomValuesRepo } from '../repos/custom-values-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import {
  type ClaimedRun,
  type LoggedMessage,
  type RunAction,
  type RunClaim,
  type StepEffect,
  type WorkflowRun,
  type WorkflowRunStep,
  WorkflowRunsRepo,
  claimDueRun,
} from '../repos/workflow-runs-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'

export interface WorkflowRunPayload {
  locationId: string
  workflowId: string
  contactId: string | null
  triggerType: string
}

export interface WorkflowRunnerDeps {
  db: Database
  /** The clock. Tests pass their own so a 30-minute wait takes no time. */
  now?: () => Date
}

/** Tries a step gets, counting ones where the worker died, before its run fails. */
export const MAX_ATTEMPTS = 5

/** How long a worker owns a run without saving a step. After that it is presumed
 *  dead and another worker may take over. Every saved step renews it. */
const CLAIM_MS = 5 * 60_000

const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 4 * 60_000

/** Translate a wait step's config into milliseconds. Sums any supported units;
 *  ignores zero/negative/non-numeric values so a delay is never negative. */
export function waitMs(config: Record<string, unknown>): number {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const secs = n(config.seconds) + n(config.minutes) * 60 + n(config.hours) * 3600 + n(config.days) * 86_400
  return secs * 1000
}

/** A wait's length in words, such as "2 days 1 hour". Empty if no time is set. */
function waitLength(config: Record<string, unknown>): string {
  const units: [string, unknown][] = [
    ['day', config.days],
    ['hour', config.hours],
    ['minute', config.minutes],
    ['second', config.seconds],
  ]
  return units
    .filter(([, v]) => typeof v === 'number' && v > 0)
    .map(([label, v]) => `${v as number} ${label}${(v as number) === 1 ? '' : 's'}`)
    .join(' ')
}

/**
 * Work out one action's result row and the change it makes, without making it:
 * the repo saves both together. Effects are real where we can be honest about
 * them: add_tag changes the contact; send_sms/send_email render the body with
 * merge fields and log an activity event (wiring these to a live SMS/email
 * carrier is a later integration, so we never claim "delivered"). A missing
 * contact or empty config yields a `skipped` step rather than a failure.
 */
function planAction(
  action: RunAction,
  contact: Contact | null,
  position: number,
  customValues: Record<string, string>,
): { step: WorkflowRunStep; effect: StepEffect | null } {
  const base = { position, type: action.type }
  const skip = (detail: string) => ({ step: { ...base, status: 'skipped' as const, detail }, effect: null })

  switch (action.type) {
    case 'add_tag': {
      const tag = typeof action.config.tag === 'string' ? action.config.tag.trim() : ''
      if (!tag) return skip('No tag configured')
      if (!contact) return skip('No contact to tag')
      return {
        step: { ...base, status: 'done', detail: `Added tag "${tag}"` },
        effect: { kind: 'add_tag', contactId: contact.id, tag },
      }
    }
    case 'send_sms':
    case 'send_email': {
      const channel = action.type === 'send_sms' ? 'SMS' : 'Email'
      if (!contact) return skip(`No contact to send ${channel}`)
      const body = renderTemplate(
        typeof action.config.body === 'string' ? action.config.body : '',
        contact,
        customValues,
      )
      const subject =
        action.type === 'send_email' && typeof action.config.subject === 'string'
          ? renderTemplate(action.config.subject, contact, customValues)
          : null
      const preview = body.length > 60 ? `${body.slice(0, 60)}…` : body
      return {
        step: { ...base, status: 'done', detail: `${channel} logged: "${preview}"` },
        effect: {
          kind: 'log_activity',
          contactId: contact.id,
          payload: {
            action: action.type,
            channel: action.type === 'send_sms' ? 'sms' : 'email',
            subject,
            body,
            status: 'logged',
          },
        },
      }
    }
    default:
      return skip(`Unsupported action: ${action.type}`)
  }
}

/**
 * Run a claimed run from its current step until it waits, ends, or can't go on.
 * Every save checks that this worker still holds the claim, so a worker that was
 * presumed dead can't act on a run someone else took over. A failing step is
 * handed back to the sweeper to retry rather than thrown to the caller.
 */
async function executeRun(
  deps: WorkflowRunnerDeps,
  claimed: ClaimedRun,
  token: string,
): Promise<WorkflowRun> {
  const { db } = deps
  const now = deps.now ?? (() => new Date())
  const { actions } = claimed
  let { run, position, attempts } = claimed
  const runsRepo = new WorkflowRunsRepo(db, run.location_id)

  const claim = (): RunClaim => ({ runId: run.id, token, position })
  // An empty save means the run is no longer ours, so report it as it is now.
  const orCurrent = async (saved: WorkflowRun | undefined) => saved ?? (await runsRepo.get(run.id)) ?? run
  const fail = async (detail: string) =>
    orCurrent(
      await runsRepo.fail(claim(), {
        position,
        type: actions[position]!.type,
        status: 'failed',
        detail,
      }),
    )

  // Errors are counted below, so going over the limit means workers kept dying on
  // this step. Stop before running it again.
  if (attempts > MAX_ATTEMPTS && position < actions.length) {
    return fail(`Stopped after ${MAX_ATTEMPTS} attempts that never finished`)
  }

  try {
    // Read once per run, and again after a wait, so edits made meanwhile to the
    // contact or the location's custom values are picked up.
    const contact = run.contact_id
      ? ((await new ContactsRepo(db, run.location_id).get(run.contact_id)) ?? null)
      : null
    const customValues = await new CustomValuesRepo(db, run.location_id).map()

    while (position < actions.length) {
      const action = actions[position]!

      if (action.type === 'wait') {
        const step: WorkflowRunStep = {
          position,
          type: 'wait',
          status: 'waiting',
          detail: `Waiting ${waitLength(action.config)}`.trim(),
        }
        const resumeAt = new Date(now().getTime() + waitMs(action.config))
        const waiting = await runsRepo.startWait(claim(), step, resumeAt)
        return waiting ?? orCurrent(await runsRepo.hold(claim(), now()))
      }

      const { step, effect } = planAction(action, contact, position, customValues)
      const saved = await runsRepo.advance(claim(), step, effect, new Date(now().getTime() + CLAIM_MS))
      // Either the workflow was paused, so hold the run, or the claim was lost, in
      // which case hold does nothing.
      if (!saved) return orCurrent(await runsRepo.hold(claim(), now()))
      run = saved
      position += 1
      attempts = 1
    }

    return await orCurrent(await runsRepo.complete(claim()))
  } catch (err) {
    console.error(`workflow run ${run.id} hit an error at step ${position}`, err)
    if (attempts >= MAX_ATTEMPTS && position < actions.length) {
      return fail(`Failed after ${MAX_ATTEMPTS} attempts`)
    }
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS)
    return orCurrent(await runsRepo.retryAt(claim(), new Date(now().getTime() + delay)))
  }
}

/**
 * Start a workflow for one contact and run it up to its first wait. The steps are
 * copied into the run, so later edits only affect new runs.
 *
 * `requiresLive` ties the run to the workflow staying live; the dispatcher sets
 * it, while a manual test leaves it off so it can drive a draft. `eventKey` makes
 * starting idempotent: if this event already started this workflow, the existing
 * run is returned untouched, and the sweeper stays responsible for finishing it.
 */
export async function runWorkflow(
  deps: WorkflowRunnerDeps,
  payload: WorkflowRunPayload,
  opts: { requiresLive?: boolean; eventKey?: string } = {},
): Promise<WorkflowRun> {
  const { db } = deps
  const { locationId, workflowId } = payload
  const now = deps.now ?? (() => new Date())

  const workflow = await new WorkflowsRepo(db, locationId).get(workflowId)
  if (!workflow) throw new Error(`workflow ${workflowId} not found in ${locationId}`)

  const saved = await new WorkflowActionsRepo(db, locationId).listByWorkflow(workflowId)
  const actions: RunAction[] = saved.map(({ type, config }) => ({ type, config }))

  const runsRepo = new WorkflowRunsRepo(db, locationId)
  const token = nanoid()
  const run = await runsRepo.create({
    workflowId,
    contactId: payload.contactId,
    triggerType: payload.triggerType,
    actions,
    requiresLive: opts.requiresLive ?? false,
    eventKey: opts.eventKey ?? null,
    token,
    claimExpiresAt: new Date(now().getTime() + CLAIM_MS),
  })
  if (!run) {
    const existing = opts.eventKey ? await runsRepo.getByEvent(workflowId, opts.eventKey) : undefined
    if (!existing) throw new Error(`workflow ${workflowId} run could not be created`)
    return existing
  }
  return executeRun(deps, { run, actions, position: 0, attempts: 1 }, token)
}

/** What one step would do, worked out without doing it. */
export interface WorkflowPreviewStep {
  position: number
  type: string
  outcome: 'run' | 'wait' | 'skip'
  detail: string
  /** The whole message, for steps that would log one. */
  message?: Pick<LoggedMessage, 'channel' | 'subject' | 'body'>
}

/**
 * Dry run: list what each saved step would do for a contact. It only reads, and
 * it plans steps with the same code as a real run. The caller checks that the
 * workflow exists and loads the contact, both in this location.
 */
export async function previewWorkflow(
  db: Database,
  input: { locationId: string; workflowId: string; contact: Contact | null },
): Promise<WorkflowPreviewStep[]> {
  const { locationId, workflowId, contact } = input
  const actions = await new WorkflowActionsRepo(db, locationId).listByWorkflow(workflowId)
  const customValues = await new CustomValuesRepo(db, locationId).map()

  return actions.map((action, position) => {
    const base = { position, type: action.type }
    if (action.type === 'wait') {
      const length = waitLength(action.config)
      const detail = length ? `Would wait ${length}` : 'No wait time set, so it would continue soon after'
      return { ...base, outcome: 'wait', detail }
    }

    const { step, effect } = planAction(action, contact, position, customValues)
    if (!effect) return { ...base, outcome: 'skip', detail: step.detail }
    if (effect.kind === 'add_tag') {
      return { ...base, outcome: 'run', detail: `Would add the tag "${effect.tag}"` }
    }
    const { channel, subject, body } = effect.payload
    return {
      ...base,
      outcome: 'run',
      detail: `Would log this ${channel === 'sms' ? 'SMS' : 'email'} without sending it`,
      message: { channel, subject, body },
    }
  })
}

/**
 * Continue every run that is due: finished waits, retries, and runs whose worker
 * died. Safe to call from several processes at once, since each run is claimed by
 * one worker at a time.
 */
export async function resumeDueRuns(deps: WorkflowRunnerDeps): Promise<void> {
  const clock = deps.now ?? (() => new Date())
  for (;;) {
    const now = clock()
    const token = nanoid()
    const claimed = await claimDueRun(deps.db, {
      now,
      token,
      claimExpiresAt: new Date(now.getTime() + CLAIM_MS),
    })
    if (!claimed) return
    await executeRun(deps, claimed, token)
  }
}

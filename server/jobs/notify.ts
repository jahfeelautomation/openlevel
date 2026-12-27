import type { PgBoss } from 'pg-boss'
import { type Alert, type DeliverDeps, deliverAlert } from '../notifications/deliver'
import { alertForEvent } from '../notifications/from-event'
import { NOTIFY_QUEUE, SINGLE_JOB, enqueueWorkflowEvent } from './boss'
import type { WorkflowEvent } from './workflow-dispatcher'

/** Something happened (we work out who to tell and what to say), or an alert already written. */
export type NotifyJob = { event: WorkflowEvent } | { alert: Alert }

export async function handleNotify(deps: DeliverDeps, job: NotifyJob): Promise<void> {
  const alert = 'alert' in job ? job.alert : await alertForEvent(deps.db, job.event)
  if (alert) await deliverAlert(deps, alert)
}

export async function registerNotifyWorker(boss: PgBoss, deps: DeliverDeps): Promise<void> {
  await boss.work<NotifyJob>(NOTIFY_QUEUE, SINGLE_JOB, async (jobs) => {
    for (const job of jobs) await handleNotify(deps, job.data)
  })
}

/** Queues a job. A failure is logged and swallowed: a missed alert must never undo the booking or text behind it. */
async function enqueueNotify(boss: Pick<PgBoss, 'send'>, job: NotifyJob): Promise<void> {
  try {
    await boss.send(NOTIFY_QUEUE, job)
  } catch (err) {
    console.error('Could not queue an alert:', err instanceof Error ? err.message : err)
  }
}

export const raiseAlert = (boss: Pick<PgBoss, 'send'>, alert: Alert) => enqueueNotify(boss, { alert })

/** Something happened: start the automations that wait for it, and tell the people who should know. */
export async function raiseEvent(boss: Pick<PgBoss, 'send'>, event: WorkflowEvent): Promise<void> {
  await enqueueWorkflowEvent(boss, event)
  await enqueueNotify(boss, { event })
}

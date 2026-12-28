import type { TriggerType } from '../lib/automation-vocab'
import { ContactListsRepo } from '../repos/contact-lists-repo'
import type { WorkflowRun } from '../repos/workflow-runs-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { type WorkflowRunnerDeps, runWorkflow } from './workflow-runner'

/**
 * A real thing that happened in a location — a contact was created, a message
 * came in, an opportunity opened. The dispatcher turns it into workflow runs.
 */
export interface WorkflowEvent {
  locationId: string
  triggerType: TriggerType
  contactId: string | null
  /** Identifies the event however many times it is queued. Build it with `eventKey()`. */
  eventKey: string
  /** For `tag_added`: the tag that was added. Only automations listening for it start. */
  tag?: string
  /** For `deal_stage_changed`: the stage the deal moved into. Only automations for it start. */
  stageId?: string
  /** For `deal_status_changed`: the deal's new status. Only automations for it start. */
  dealStatus?: string
  /** The signed-in person who did it, so they are not alerted about their own action. */
  actorId?: string
}

/** An event as read from the queue. Jobs queued before events had keys have none. */
export type QueuedWorkflowEvent = Omit<WorkflowEvent, 'eventKey'> & { eventKey?: string }

/**
 * What a route calls when something happens that workflows can trigger on. In
 * prod this enqueues a `workflow.dispatch` pg-boss job (durable, off the request
 * path); in dev/tests it runs the dispatch in-process. Routes depend on this
 * shape, not on pg-boss, so they stay pure.
 */
export type WorkflowDispatch = (event: WorkflowEvent) => void | Promise<void>

/**
 * Fan one event out to every live workflow wired to that trigger, starting an
 * honest run for each. Draft workflows are ignored (only `status = 'live'`
 * fires). Returns the runs it started so callers/tests can inspect them; an
 * event with no matching live workflow is a no-op that returns `[]`.
 *
 * Runs are started sequentially to keep ordering deterministic and avoid a
 * thundering herd on the shared DB; each run is itself cheap (a handful of
 * scoped queries) and a `wait` step saves its resume time rather than blocking
 * here.
 *
 * One workflow that can't start doesn't hold up the others: the rest are tried
 * first, then this throws so the event is retried. The event's key means a
 * workflow it already started isn't run twice. `opts.eventKey` is used only when
 * the event has no key of its own.
 */
export async function dispatchWorkflowEvent(
  deps: WorkflowRunnerDeps,
  event: QueuedWorkflowEvent,
  opts: { eventKey?: string } = {},
): Promise<WorkflowRun[]> {
  const listening = await new WorkflowsRepo(deps.db, event.locationId).listLiveByTrigger(
    event.triggerType,
  )
  // A "Tag added" automation listens for one tag, a "Deal moved to a stage"
  // automation for one stage, and a "Deal status changed" automation for one status.
  // An event without one starts none of them.
  const live =
    event.triggerType === 'tag_added'
      ? listening.filter((w) => w.trigger_config?.tag === event.tag)
      : event.triggerType === 'deal_stage_changed'
        ? listening.filter((w) => w.trigger_config?.stageId === event.stageId)
        : event.triggerType === 'deal_status_changed'
          ? listening.filter((w) => w.trigger_config?.status === event.dealStatus)
          : listening

  const runs: WorkflowRun[] = []
  const errors: unknown[] = []
  for (const workflow of live) {
    try {
      // An automation limited to a saved list starts only for a contact in it right now
      // (workflows/contact-lists/CONTEXT.md). A missing or unreadable list starts no one. A skipped
      // event saves no run, so it uses up nothing.
      const listId = workflow.trigger_config?.listId
      if (listId !== undefined && listId !== null) {
        if (typeof listId !== 'string' || !event.contactId) continue
        const inList = await new ContactListsRepo(deps.db, event.locationId).hasMember(listId, event.contactId, deps.now?.() ?? new Date())
        if (!inList.ok || !inList.member) continue
      }
      runs.push(
        await runWorkflow(
          deps,
          {
            locationId: event.locationId,
            workflowId: workflow.id,
            contactId: event.contactId,
            triggerType: event.triggerType,
          },
          { requiresLive: true, eventKey: event.eventKey ?? opts.eventKey },
        ),
      )
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length) {
    throw new AggregateError(errors, `${errors.length} of ${live.length} workflows could not be run`)
  }
  return runs
}

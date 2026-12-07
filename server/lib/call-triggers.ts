import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { CallsRepo } from '../repos/calls-repo'
import type { TriggerType } from './automation-vocab'
import { eventKey } from './event-key'

/** Which automations an inbound call that just ended starts. Outgoing calls start none. */
export function callTrigger(direction: string, status: string): TriggerType | null {
  if (direction !== 'inbound') return null
  if (status === 'completed') return 'call_received'
  if (status === 'voicemail') return 'voicemail_left'
  if (status === 'no-answer' || status === 'busy' || status === 'failed') return 'call_missed'
  return null
}

/**
 * The one place a finished call is put on its contact's timeline and starts automations
 * (workflows/call-history, workflows/phone-triggers). The timeline row is added once, so the trigger fires once, keyed
 * by the saved call: a repeated or racing delivery, or a later delivery that only adds a transcript, starts nothing.
 * Returns whether the call was newly recorded.
 */
export async function recordFinishedCall(
  db: Database,
  locationId: string,
  callId: string,
  dispatch?: WorkflowDispatch,
): Promise<boolean> {
  const calls = new CallsRepo(db, locationId)
  const added = await calls.recordHistory(callId)
  if (!added || !dispatch) return added
  const call = await calls.get(callId)
  const trigger = call ? callTrigger(call.direction, call.status) : null
  if (call && trigger && call.contact_id) {
    await dispatch({ locationId, triggerType: trigger, contactId: call.contact_id, eventKey: eventKey(trigger, 'call', call.id) })
  }
  return added
}

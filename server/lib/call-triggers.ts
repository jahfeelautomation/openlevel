import type { Database } from '../db/database'
import type { CallWords } from '../jobs/call-follow-up'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { type Notify, tellEvent } from '../notifications/people-alerts'
import { CallsRepo, callEnded } from '../repos/calls-repo'
import type { TriggerType } from './automation-vocab'
import { eventKey } from './event-key'

/** Asks for a suggested note and next step from an ended call (workflows/call-follow-up/CONTEXT.md). */
export type OnCallWords = (call: CallWords) => void | Promise<void>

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
 * (workflows/call-history, workflows/phone-triggers). The timeline row is added once and the trigger is keyed by the
 * saved call, so a repeated or racing delivery starts nothing new. Returns whether the call was newly recorded.
 */
export async function recordFinishedCall(
  db: Database,
  locationId: string,
  callId: string,
  dispatch?: WorkflowDispatch,
  notify?: Notify,
  onCallWords?: OnCallWords,
): Promise<boolean> {
  const calls = new CallsRepo(db, locationId)
  const added = await calls.recordHistory(callId)
  if (!dispatch && !notify && !onCallWords) return added
  const call = await calls.get(callId)
  if (call?.contact_id && callEnded(call.status) && (call.transcript?.trim() || call.summary?.trim())) {
    try {
      await onCallWords?.({ locationId, callId })
    } catch (err) {
      console.error('call follow-up enqueue failed', err instanceof Error ? err.message : 'unknown error')
    }
  }
  const trigger = call ? callTrigger(call.direction, call.status) : null
  if (!call || !trigger) return added
  const event = { locationId, triggerType: trigger, contactId: call.contact_id, eventKey: eventKey(trigger, 'call', call.id) }
  // Nobody to run an automation for, but the team still needs to know someone called.
  if (!call.contact_id) await tellEvent({ db, notify }, event)
  else if (dispatch) {
    // Sent again on every delivery, not only the first: the event key makes a second one start nothing, and it lets a
    // delivery that follows a failed enqueue start the run after all. A failure here is logged and never breaks the
    // answer Twilio is waiting for.
    try {
      await dispatch(event)
    } catch (err) {
      console.error('call trigger dispatch failed', err instanceof Error ? err.message : 'unknown error')
    }
  }
  return added
}

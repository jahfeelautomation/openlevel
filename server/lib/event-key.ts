import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import type { InboundEvent } from '../routes/webhooks-chatwoot'
import type { TriggerType } from './automation-vocab'

/** The kinds of saved record that can show an event happened. */
export type EventRecord =
  | 'appointment'
  | 'contact'
  | 'form_submission'
  | 'funnel_submission'
  | 'message'
  | 'opportunity'
  | 'proposal'
  | 'survey_submission'
  | 'trigger_link_click'

/**
 * Identify an event by the saved record that shows it happened, so the same event
 * gets the same key however many times it is queued. The trigger is included
 * because one record can send two events.
 */
export function eventKey(trigger: TriggerType, record: EventRecord, id: string): string {
  return `${trigger}:${record}:${id}`
}

/** The event for a new customer message. */
export function inboundMessageEvent(
  e: Pick<InboundEvent, 'locationId' | 'contactId' | 'messageId'>,
): WorkflowEvent {
  return {
    locationId: e.locationId,
    triggerType: 'inbound_message',
    contactId: e.contactId,
    eventKey: eventKey('inbound_message', 'message', e.messageId),
  }
}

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
  | 'stage_move'
  | 'status_change'
  | 'survey_submission'
  | 'tag_add'
  | 'trigger_link_click'

/**
 * Identify an event by the saved record that shows it happened, so the same event
 * gets the same key however many times it is queued. The trigger is included
 * because one record can send two events.
 */
export function eventKey(trigger: TriggerType, record: EventRecord, id: string): string {
  return `${trigger}:${record}:${id}`
}

/** The event for a tag newly added to a contact, keyed by its saved tag add. */
export function tagAddedEvent(
  locationId: string,
  contactId: string,
  tag: string,
  addId: string,
): WorkflowEvent {
  return {
    locationId,
    triggerType: 'tag_added',
    contactId,
    tag,
    eventKey: eventKey('tag_added', 'tag_add', addId),
  }
}

/** The event for a deal moved into a different stage, keyed by its saved stage move. */
export function dealStageEvent(
  locationId: string,
  deal: { contact_id: string | null; stage_id: string },
  moveId: string,
): WorkflowEvent {
  return {
    locationId,
    triggerType: 'deal_stage_changed',
    contactId: deal.contact_id ?? null,
    stageId: deal.stage_id,
    eventKey: eventKey('deal_stage_changed', 'stage_move', moveId),
  }
}

/** The event for a deal's status changed, keyed by its saved status change. */
export function dealStatusEvent(
  locationId: string,
  deal: { contact_id: string | null; status: string },
  changeId: string,
): WorkflowEvent {
  return {
    locationId,
    triggerType: 'deal_status_changed',
    contactId: deal.contact_id ?? null,
    dealStatus: deal.status,
    eventKey: eventKey('deal_status_changed', 'status_change', changeId),
  }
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

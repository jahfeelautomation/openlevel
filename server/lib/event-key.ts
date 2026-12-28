import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import type { InboundEvent } from '../routes/webhooks-chatwoot'
import type { TriggerType } from './automation-vocab'

/** The kinds of saved record that can show an event happened. */
export type EventRecord =
  | 'appointment'
  | 'call'
  | 'contact'
  | 'form_submission'
  | 'funnel_submission'
  | 'invoice'
  | 'message'
  | 'opportunity'
  | 'proposal'
  | 'stage_move'
  | 'status_change'
  | 'survey_submission'
  | 'tag_add'
  | 'task_completion'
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

/**
 * The event for an invoice marked paid, keyed by the invoice. A paid invoice never
 * opens again, so the invoice is paid once and this key is the payment.
 */
export function paymentReceivedEvent(
  locationId: string,
  invoice: { id: string; contact_id: string | null },
): WorkflowEvent {
  return {
    locationId,
    triggerType: 'payment_received',
    contactId: invoice.contact_id ?? null,
    eventKey: eventKey('payment_received', 'invoice', invoice.id),
  }
}

/**
 * The event for a task marked done, keyed by the task and the time it was first
 * marked done. Marking it done again keeps that time, so it is the same event.
 * Reopening it and marking it done again is a new one.
 */
export function taskCompletedEvent(
  locationId: string,
  task: { id: string; contact_id: string; completed_at: string | Date },
): WorkflowEvent {
  const at = new Date(task.completed_at).toISOString()
  return {
    locationId,
    triggerType: 'task_completed',
    contactId: task.contact_id,
    eventKey: eventKey('task_completed', 'task_completion', `${task.id}@${at}`),
  }
}

/** The event for a new customer message. */
export function inboundMessageEvent(
  e: Pick<InboundEvent, 'locationId' | 'messageId'> & { contactId: string | null },
): WorkflowEvent {
  return {
    locationId: e.locationId,
    triggerType: 'inbound_message',
    contactId: e.contactId,
    eventKey: eventKey('inbound_message', 'message', e.messageId),
  }
}

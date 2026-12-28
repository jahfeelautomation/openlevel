// Shared automation vocabulary: the closed set of triggers that can start a
// workflow and the actions a step can take. Kept as plain string unions (not a
// DB enum) so the vocab can grow without a migration; the route validates
// against these arrays with Zod and the web UI mirrors the labels.

export const TRIGGER_TYPES = [
  'contact_created',
  'inbound_message',
  'appointment_booked',
  'appointment_completed',
  'appointment_no_show',
  'opportunity_created',
  'trigger_link_clicked',
  'survey_submitted',
  'proposal_signed',
  'tag_added',
  'deal_stage_changed',
  'deal_status_changed',
  'payment_received',
  'task_completed',
  'call_received',
  'call_missed',
  'voicemail_left',
  'text_failed',
] as const

export const ACTION_TYPES = ['send_sms', 'send_email', 'add_tag', 'remove_tag', 'create_task', 'move_deal', 'assign_owner', 'notify_team', 'wait'] as const

export type TriggerType = (typeof TRIGGER_TYPES)[number]
export type ActionType = (typeof ACTION_TYPES)[number]

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  contact_created: 'New contact created',
  inbound_message: 'Inbound message received',
  appointment_booked: 'Appointment booked',
  appointment_completed: 'Visit completed',
  appointment_no_show: 'Customer did not show up',
  opportunity_created: 'Opportunity created',
  trigger_link_clicked: 'Trigger link clicked',
  survey_submitted: 'Survey submitted',
  proposal_signed: 'Proposal signed',
  tag_added: 'Tag added',
  deal_stage_changed: 'Deal moved to a stage',
  deal_status_changed: 'Deal status changed',
  payment_received: 'Payment received',
  task_completed: 'Task completed',
  call_received: 'Call answered',
  call_missed: 'Call missed',
  voicemail_left: 'Voicemail left',
  text_failed: 'Text not delivered',
}

export const ACTION_LABELS: Record<ActionType, string> = {
  send_sms: 'Send SMS',
  send_email: 'Send email',
  add_tag: 'Add tag',
  remove_tag: 'Remove tag',
  create_task: 'Create a task',
  move_deal: 'Move a deal',
  assign_owner: 'Assign someone',
  notify_team: 'Alert the team',
  wait: 'Wait',
}

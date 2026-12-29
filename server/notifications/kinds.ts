/** Every kind of alert a person can get. The app's settings screen, its Android channels and its
 *  sounds all come from this list. An Android channel's sound cannot change once a phone has it,
 *  so give a changed sound a new kind instead of editing one here. */
export type AlertSound = 'message.wav' | 'lead.wav' | 'call.wav' | 'money.wav' | 'default'

export interface AlertKindInfo {
  label: string
  group: 'Messages' | 'Leads and deals' | 'Calls' | 'Calendar' | 'Tasks' | 'Money' | 'Other'
  sound: AlertSound
}

export const ALERT_KINDS = {
  message: { label: 'New messages', group: 'Messages', sound: 'message.wav' },
  draft_waiting: { label: 'AI replies waiting for you', group: 'Messages', sound: 'message.wav' },
  message_failed: { label: 'Messages that did not send', group: 'Messages', sound: 'default' },
  new_lead: { label: 'New leads', group: 'Leads and deals', sound: 'lead.wav' },
  assigned: { label: 'Contacts and conversations given to you', group: 'Leads and deals', sound: 'default' },
  deal_moved: { label: 'Deals added or moved', group: 'Leads and deals', sound: 'default' },
  deal_won: { label: 'Deals won or lost', group: 'Leads and deals', sound: 'money.wav' },
  proposal_signed: { label: 'Proposals signed', group: 'Leads and deals', sound: 'money.wav' },
  missed_call: { label: 'Missed calls', group: 'Calls', sound: 'call.wav' },
  voicemail: { label: 'Voicemails', group: 'Calls', sound: 'call.wav' },
  booking: { label: 'New appointments', group: 'Calendar', sound: 'lead.wav' },
  booking_changed: { label: 'Appointments changed or cancelled', group: 'Calendar', sound: 'default' },
  booking_reminder: { label: 'Appointment reminders', group: 'Calendar', sound: 'default' },
  task_assigned: { label: 'Tasks given to you', group: 'Tasks', sound: 'default' },
  task_due: { label: 'Tasks due', group: 'Tasks', sound: 'default' },
  daily_summary: { label: 'Daily summary', group: 'Tasks', sound: 'default' },
  payment: { label: 'Payments received', group: 'Money', sound: 'money.wav' },
  review: { label: 'New reviews', group: 'Other', sound: 'default' },
  post_failed: { label: 'Social posts that did not go out', group: 'Other', sound: 'default' },
  team_alert: { label: 'Alerts from your automations', group: 'Other', sound: 'default' },
  test: { label: 'Test alert', group: 'Other', sound: 'default' },
} as const satisfies Record<string, AlertKindInfo>

export type AlertKind = keyof typeof ALERT_KINDS

/** Where tapping an alert goes, plus what its buttons need to do their job. */
export interface AlertTarget {
  screen: string
  id?: string
  contactId?: string
  draftId?: string
}

/** These lose their value within minutes, so they may break through Focus. Everything else waits. */
const URGENT = new Set<AlertKind>(['new_lead', 'missed_call', 'voicemail', 'booking_reminder', 'task_due'])

/** The set of buttons the app shows on an alert, or none. The names match `mobile/lib/alert-buttons.ts`. */
function buttons(kind: AlertKind, target: AlertTarget): string | undefined {
  if (kind === 'message') return 'message'
  if (kind === 'draft_waiting' && target.draftId) return 'draft'
  if (kind === 'booking') return 'booking'
  if (target.screen === 'task' && target.contactId) return 'task'
  if (target.screen === 'contact') return 'person'
  return undefined
}

/** How a phone should show an alert: its buttons, what it stacks with, and whether it can wait. */
export function alertStyle(kind: AlertKind, target: AlertTarget, locationId: string) {
  const categoryId = buttons(kind, target)
  return {
    ...(categoryId ? { categoryId } : {}),
    threadId: target.id ? `${target.screen}:${target.id}` : `${locationId}:${target.screen}`,
    interruptionLevel: URGENT.has(kind) ? ('time-sensitive' as const) : ('active' as const),
  }
}

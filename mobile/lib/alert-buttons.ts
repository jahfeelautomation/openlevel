import type { AlertData } from './alert-route'

export type AlertButton = {
  id: string
  title: string
  /** Opens a text box on the alert itself. */
  reply?: boolean
  /** Opens the app. The rest work without leaving the lock screen. */
  opens?: boolean
}

const SNOOZE: AlertButton = { id: 'snooze', title: 'Remind me in an hour' }

/** Buttons under an alert. The server picks the set by name in `server/notifications/kinds.ts`. */
export const ALERT_BUTTONS: Record<string, AlertButton[]> = {
  message: [{ id: 'reply', title: 'Reply', reply: true }, { id: 'read', title: 'Mark read' }, SNOOZE],
  // An alert can cut a long reply short, so it is always read in the app before it goes out.
  draft: [{ id: 'review', title: 'Check and send', opens: true }, { id: 'reject', title: 'Do not send' }],
  booking: [{ id: 'confirm', title: 'Confirm' }, SNOOZE],
  task: [{ id: 'done', title: 'Mark done' }, SNOOZE],
  person: [{ id: 'call', title: 'Call', opens: true }, { id: 'text', title: 'Message', opens: true }, SNOOZE],
}

const QUIET = new Set(Object.values(ALERT_BUTTONS).flat().filter((b) => !b.opens).map((b) => b.id))
export const opensApp = (buttonId: string) => !QUIET.has(buttonId)

export type ButtonRequest = { method: 'POST' | 'PATCH'; path: string; body: Record<string, unknown> }

/** The request a button makes, or null when it makes none. */
export function buttonRequest(buttonId: string, data: AlertData | undefined, text = ''): ButtonRequest | null {
  const { locationId, id, contactId, draftId, notificationId } = data ?? {}
  if (buttonId === 'read') {
    return notificationId ? { method: 'POST', path: '/api/notifications/read', body: { ids: [notificationId] } } : null
  }
  if (!locationId || !id) return null
  const at = (...parts: string[]) => `/api/loc/${[locationId, ...parts].map(encodeURIComponent).join('/')}`
  switch (buttonId) {
    case 'reply': {
      const body = text.trim()
      if (!body || !notificationId) return null
      // A phone can report one press twice. The key makes the server send it once.
      return {
        method: 'POST',
        path: at('conversations', id, 'messages'),
        body: { body, sendKey: `alert-reply-${notificationId}` },
      }
    }
    case 'reject':
      return draftId ? { method: 'POST', path: at('conversations', id, 'reply-drafts', draftId, 'reject'), body: {} } : null
    case 'done':
      return contactId ? { method: 'PATCH', path: at('contacts', contactId, 'tasks', id), body: { completed: true } } : null
    case 'confirm':
      return { method: 'PATCH', path: at('calendars', 'appointments', id), body: { status: 'confirmed', was: 'scheduled' } }
    default:
      return null
  }
}

type Shown = { title?: string | null; body?: string | null; data?: any; categoryIdentifier?: string | null }

/** The same alert again, for "Remind me in an hour". */
export const snoozeCopy = (shown: Shown) => ({
  title: shown.title,
  body: shown.body,
  data: shown.data,
  ...(shown.categoryIdentifier ? { categoryIdentifier: shown.categoryIdentifier } : {}),
  sound: true,
})

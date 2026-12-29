/** What an alert carries. The server builds it in `server/notifications/deliver.ts`. */
export type AlertData = {
  screen?: string
  id?: string
  contactId?: string
  draftId?: string
  locationId?: string
  kind?: string
  notificationId?: string
}

/** What an alert carries. Android hands it over as text when a button starts the closed app. */
export function alertData(content: any): AlertData {
  try {
    return (typeof content?.dataString === 'string' ? JSON.parse(content.dataString) : content?.data) ?? {}
  } catch {
    return {}
  }
}

const BELL = '/notifications'

/** The screen an alert opens. Anything this version of the app does not know opens the bell. */
export function alertPath(data: AlertData | undefined, buttonId?: string): string {
  const open = (screen: string, id = data?.id) => (id ? `/${screen}/${encodeURIComponent(id)}` : BELL)
  switch (data?.screen) {
    case 'contact': {
      const path = open('contact')
      return data.id && (buttonId === 'call' || buttonId === 'text') ? `${path}?then=${buttonId}` : path
    }
    case 'conversation':
    case 'appointment':
    case 'deal':
    case 'social':
      return open(data.screen)
    case 'task':
      return data.contactId ? open('contact', data.contactId) : '/tasks'
    case 'contacts':
      return '/contacts'
    case 'calls':
      return '/calls'
    case 'reviews':
      return '/reviews'
    case 'today':
      return '/'
    default:
      return BELL
  }
}

export type Cleared = { gone: string[] | 'all'; unread: number }

/**
 * The silent push that takes alerts off this phone after they were read somewhere else.
 * Android sends the data as text. An iPhone sends it as an object, sometimes inside `body`.
 */
export function silentPush(payload: any): Cleared | null {
  let data = payload?.data
  try {
    if (typeof data?.dataString === 'string') data = JSON.parse(data.dataString)
    else if (typeof data?.body === 'string') data = JSON.parse(data.body)
    else if (data?.body) data = data.body
  } catch {
    return null
  }
  if (data?.gone !== 'all' && !Array.isArray(data?.gone)) return null
  return { gone: data.gone, unread: Number(data.unread) || 0 }
}

export interface PushMessage {
  to: string
  title?: string
  body?: string
  data: Record<string, unknown>
  sound?: string
  badge?: number
  channelId?: string
  priority?: 'default' | 'normal' | 'high'
  categoryId?: string
  threadId?: string
  interruptionLevel?: 'active' | 'critical' | 'passive' | 'time-sensitive'
  /** A message with no words: it wakes the app to tidy up and shows nothing. */
  contentAvailable?: boolean
}

/** Expo's answer for one phone, in the order the messages were sent. */
export type PushTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message?: string; details?: { error?: string } }

export type PushSender = (messages: PushMessage[]) => Promise<PushTicket[]>

/** What Apple or Google said later about each ticket. Tickets with no answer yet are missing. */
export type PushReceipts = (
  ticketIds: string[],
) => Promise<Record<string, { status: 'ok' } | { status: 'error'; message?: string; details?: { error?: string } }>>

const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
const SEND_URL = 'https://exp.host/--/api/v2/push/send'
/** Expo takes at most this many messages in one request. */
const GROUP = 100

/** Sends to Expo. Throws when Expo refuses or cannot be reached, so the job tries again. */
export async function sendExpoPush(messages: PushMessage[], fetchFn: typeof fetch = fetch): Promise<PushTicket[]> {
  const tickets: PushTicket[] = []
  for (let i = 0; i < messages.length; i += GROUP) {
    const res = await fetchFn(SEND_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(messages.slice(i, i + GROUP)),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await res.json().catch(() => null)) as { data?: PushTicket[] } | null
    if (!res.ok || !Array.isArray(body?.data)) throw new Error(`Expo push ${res.status}`)
    tickets.push(...body.data)
  }
  return tickets
}

export async function fetchExpoReceipts(ids: string[], fetchFn: typeof fetch = fetch): ReturnType<PushReceipts> {
  const res = await fetchFn(RECEIPTS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ids }),
    signal: AbortSignal.timeout(10_000),
  })
  const body = (await res.json().catch(() => null)) as { data?: Awaited<ReturnType<PushReceipts>> } | null
  if (!res.ok || !body?.data) throw new Error(`Expo receipts ${res.status}`)
  return body.data
}

import { messageStatusLabel } from './message-status'
import { type Person, personName } from './people'
import { socialName } from './social'

export interface Chat {
  id: string
  status: string
  channel?: string | null
  provider?: string | null
  assignee?: string | null
  contact?: Person | null
  contact_name?: string | null
  handle?: string | null
  last_message?: string | null
  last_direction?: 'inbound' | 'outbound' | null
  last_status?: string | null
  last_files?: number
  last_message_at?: string | null
  waiting?: boolean
}

export type InboxFilter = 'open' | 'waiting' | 'mine' | 'closed'

export function inboxRow(chat: Chat) {
  const files = chat.last_files ?? 0
  const words = chat.last_message?.replace(/\s+/g, ' ').trim()
  const said = words || (files ? (files === 1 ? '1 picture or file' : `${files} pictures or files`) : '')
  const ours = chat.last_direction === 'outbound'
  return {
    who: socialName(chat) ?? personName(chat.contact),
    what: said ? (ours ? `You: ${said}` : said) : 'No messages yet',
    problem: messageStatusLabel({ direction: chat.last_direction ?? undefined, status: chat.last_status }),
    waiting: !!chat.waiting,
  }
}

/** The server sends newest first. Waiting turns that round: whoever has waited longest comes first. */
export function inboxList<T extends Chat>(chats: T[], show: InboxFilter, me?: string): T[] {
  if (show === 'closed') return chats.filter((c) => c.status !== 'open')
  const open = chats.filter((c) => c.status === 'open')
  if (show === 'mine') return open.filter((c) => !!me && c.assignee === me)
  if (show === 'waiting')
    return open.filter((c) => c.waiting).sort((a, b) => (a.last_message_at ?? '').localeCompare(b.last_message_at ?? ''))
  return open
}

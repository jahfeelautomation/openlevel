import { money } from './format'
import { type Chat, inboxRow } from './inbox'
import { type Person, personName, phoneLabel, searchPeople } from './people'

interface DealRow {
  id: string
  name: string
  contact_name?: string | null
  status: string
  value_cents?: number | string | null
}

export interface Found {
  id: string
  kind: 'contact' | 'conversation' | 'deal'
  title: string
  detail: string
  path: string
}

const MOST = 20

/** One box over people, conversations and deals. Groups with nothing in them are left out. */
export function searchAll(
  all: { contacts: (Person & { id: string })[]; chats: Chat[]; deals: DealRow[] },
  text: string,
): { title: string; data: Found[] }[] {
  const want = text.trim().toLowerCase()
  if (!want) return []
  const has = (...words: (string | null | undefined)[]) => words.some((w) => w?.toLowerCase().includes(want))

  const contacts = searchPeople(all.contacts, text).map((p): Found => ({
    id: p.id,
    kind: 'contact',
    title: personName(p),
    detail: p.phones?.[0] ? phoneLabel(p.phones[0]) : p.emails?.[0] ?? '',
    path: `/contact/${p.id}`,
  }))
  const chats = all.chats
    .map((chat) => ({ chat, row: inboxRow(chat) }))
    .filter(({ chat, row }) => has(row.who, chat.last_message))
    .map(({ chat, row }): Found => ({
      id: chat.id, kind: 'conversation', title: row.who, detail: row.what, path: `/conversation/${chat.id}`,
    }))
  const deals = all.deals
    .filter((d) => has(d.name, d.contact_name))
    .map((d): Found => ({
      id: d.id,
      kind: 'deal',
      title: d.name,
      detail: [d.contact_name && phoneLabel(d.contact_name), Number(d.value_cents ?? 0) > 0 && money(d.value_cents)]
        .filter(Boolean)
        .join(', '),
      path: `/deal/${d.id}`,
    }))

  return [
    { title: 'Contacts', data: contacts.slice(0, MOST) },
    { title: 'Conversations', data: chats.slice(0, MOST) },
    { title: 'Deals', data: deals.slice(0, MOST) },
  ].filter((group) => group.data.length > 0)
}

/** The last five searches, newest first. */
export function keepSearch(last: string[], text: string): string[] {
  const now = text.trim()
  if (!now) return last
  return [now, ...last.filter((one) => one.toLowerCase() !== now.toLowerCase())].slice(0, 5)
}

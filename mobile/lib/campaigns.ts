/** Wording and audience choices for Marketing (src/features/marketing). */
export interface Delivery { waiting: number; sending: number; sent: number; skipped: number; failed: number; uncertain: number }
export interface List { id: string; name: string; count: number | null; readable?: boolean }
interface Audience { audience_tag: string | null; audience_list_id?: string | null }
export interface Campaign extends Audience {
  id: string
  name: string
  channel: string
  subject: string | null
  body: string
  status: string
  sent_count: number
  can_continue?: boolean
  delivery: Delivery
}

export const describeDelivery = (d: Delivery) =>
  ([[d.sent, 'sent'], [d.skipped, 'skipped'], [d.failed, 'failed'], [d.uncertain, 'not confirmed'], [d.waiting + d.sending, 'to go']] as const)
    .flatMap(([n, label]) => (n > 0 ? [`${n} ${label}`] : []))
    .join(', ')

type Tagged = { tags: string[] }
const withTag = (contacts: Tagged[], tag: string) => contacts.filter((c) => c.tags.includes(tag)).length

export function audiences(contacts: Tagged[], lists: List[]) {
  const tags = [...new Set(contacts.flatMap((c) => c.tags))].sort()
  return [
    { id: 'all', label: `All contacts (${contacts.length})`, count: contacts.length },
    ...lists.filter((l) => l.readable !== false).map((l) => ({ id: `list:${l.id}`, label: `List: ${l.name} (${l.count ?? 0})`, count: l.count ?? 0 })),
    ...tags.map((tag) => ({ id: `tag:${tag}`, label: `Tag: ${tag} (${withTag(contacts, tag)})`, count: withTag(contacts, tag) })),
  ]
}

/** What to save for a choice. An unknown choice throws, so it can never turn into everyone. */
export function audienceBody(id: string): { audienceTag: string | null; audienceListId: string | null } {
  if (id === 'all') return { audienceTag: null, audienceListId: null }
  if (id.startsWith('tag:')) return { audienceTag: id.slice(4), audienceListId: null }
  if (id.startsWith('list:')) return { audienceTag: null, audienceListId: id.slice(5) }
  throw new Error('Choose who gets this campaign.')
}

export const audienceName = (c: Audience, lists: List[]) =>
  c.audience_list_id
    ? `List: ${lists.find((l) => l.id === c.audience_list_id)?.name ?? 'a list that no longer exists'}`
    : c.audience_tag ? `Tag: ${c.audience_tag}` : 'All contacts'

export function sendWarning(c: Audience & { channel: string }, contacts: Tagged[], lists: List[]) {
  const n = c.audience_list_id
    ? (lists.find((l) => l.id === c.audience_list_id)?.count ?? 0)
    : c.audience_tag ? withTag(contacts, c.audience_tag) : contacts.length
  return `This ${c.channel === 'email' ? 'emails' : 'texts'} ${n} ${n === 1 ? 'contact' : 'contacts'} (${audienceName(c, lists)}). People who opted out are skipped. It cannot be undone.`
}

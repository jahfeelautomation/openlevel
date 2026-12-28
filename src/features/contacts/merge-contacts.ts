// The small decisions behind merging duplicates (workflows/contact-merge/CONTEXT.md): who to offer, which one to
// suggest keeping, and the line that tells two look-alikes apart. The merge itself happens on the server.
import type { Contact } from '../../lib/api'
import { formatPhone } from '../../lib/utils'

const MOST_CHOICES = 20

/** The name to show for a contact, falling back to how to reach them. */
export const contactTitle = (c: Contact) => c.name ?? (formatPhone(c.phones[0]) || c.emails[0] || 'Unknown')

/** Every phone and email on one line. */
export const contactLine = (c: Contact) =>
  [...c.phones.map((p) => formatPhone(p)), ...c.emails].join(' · ') || 'No phone or email'

/** Contacts that could be merged into `id`, searched by name, email or phone. */
export function mergeChoices(contacts: Contact[], id: string, q: string): Contact[] {
  const term = q.trim().toLowerCase()
  const digits = /^[\d\s()+.-]+$/.test(term) ? term.replace(/\D/g, '') : ''
  return contacts
    .filter((c) => c.id !== id)
    .filter(
      (c) =>
        !term ||
        [c.name ?? '', ...c.emails].join(' ').toLowerCase().includes(term) ||
        (digits !== '' && c.phones.some((p) => p.replace(/\D/g, '').includes(digits))),
    )
    .slice(0, MOST_CHOICES)
}

const filledIn = (c: Contact) =>
  (c.name ? 1 : 0) +
  c.phones.length +
  c.emails.length +
  c.tags.length +
  (c.owner_id ? 1 : 0) +
  Object.values(c.custom_fields ?? {}).filter((v) => v !== null && v !== '').length

/** The one to keep unless the person picks otherwise: more filled in, then older. */
export function suggestKeep([a, b]: [Contact, Contact]): string {
  const more = filledIn(a) - filledIn(b)
  if (more !== 0) return more > 0 ? a.id : b.id
  return Date.parse(a.created_at) <= Date.parse(b.created_at) ? a.id : b.id
}

/** Names, links and search for contacts. Pure, so it is tested without a phone. */
export interface Person {
  name?: string | null
  first_name?: string | null
  last_name?: string | null
  phones?: string[] | null
  emails?: string[] | null
  tags?: string[] | null
}

const digits = (text: string) => text.replace(/\D/g, '')

/** +16025550100 as (602) 555-0100; anything that is not a US number as it is. */
export function phoneLabel(phone: string): string {
  if (/^\s*\+(?!1)/.test(phone)) return phone
  const us = digits(phone).replace(/^1(?=\d{10}$)/, '')
  return us.length === 10 ? `(${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}` : phone
}

export function personName(person: Person | null | undefined): string {
  const phone = person?.phones?.[0]
  return (
    person?.name?.trim() ||
    [person?.first_name, person?.last_name].filter(Boolean).join(' ').trim() ||
    (phone && phoneLabel(phone)) ||
    person?.emails?.[0] ||
    'No name'
  )
}

/** Links that open the phone's own dialer, texts and email. */
export function addressLinks(person: Person) {
  const phone = person.phones?.[0]?.replace(/[^\d+]/g, '')
  const email = person.emails?.[0]
  return {
    call: phone ? `tel:${phone}` : null,
    text: phone ? `sms:${phone}` : null,
    email: email ? `mailto:${email}` : null,
  }
}

export interface ContactForm {
  name: string | null
  phone: string | null
  email: string | null
}

/** What to send when a contact is edited: only what changed, plus what the form loaded. Null for no change. */
export function contactEdits(was: ContactForm, now: Record<keyof ContactForm, string>) {
  const edits: Partial<ContactForm> = {}
  for (const key of ['name', 'phone', 'email'] as const) {
    const value = now[key].trim() || null
    if (value !== was[key]) edits[key] = value
  }
  return Object.keys(edits).length ? { ...edits, was } : null
}

export function searchPeople<T extends Person>(people: T[], search: string): T[] {
  const text = search.trim().toLowerCase()
  if (!text) return people
  const number = /[a-z@]/.test(text) ? '' : digits(text)
  return people.filter(
    (person) =>
      personName(person).toLowerCase().includes(text) ||
      person.emails?.some((email) => email.toLowerCase().includes(text)) ||
      person.tags?.some((tag) => tag.toLowerCase().includes(text)) ||
      (number.length > 2 && person.phones?.some((phone) => digits(phone).includes(number))),
  )
}

/** One key per message typed, so a retry after a lost connection never sends it twice. */
export const sendKey = () => `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`

/** Why two contacts look like the same person: "Same phone, email and name". */
export function sameText(same: string[]): string {
  return `Same ${same.length > 1 ? `${same.slice(0, -1).join(', ')} and ${same[same.length - 1]}` : (same[0] ?? 'details')}`
}

import { type Person, personName, phoneLabel } from './people'

/** The small decisions behind merging duplicates (workflows/contact-merge/CONTEXT.md). The merge itself runs on the server. */
export type Mergeable = Person & {
  id: string
  owner_id?: string | null
  created_at?: string
  custom_fields?: Record<string, unknown> | null
}

/** Every phone and email on one line, so two people with the same name can be told apart. */
export const contactLine = (person: Person) =>
  [...(person.phones ?? []).map(phoneLabel), ...(person.emails ?? [])].join(' · ') || 'No phone or email'

const filledIn = (person: Mergeable) =>
  (person.name ? 1 : 0) +
  (person.phones?.length ?? 0) +
  (person.emails?.length ?? 0) +
  (person.tags?.length ?? 0) +
  (person.owner_id ? 1 : 0) +
  Object.values(person.custom_fields ?? {}).filter((value) => value != null && value !== '').length

/** The one to keep unless the person picks otherwise: more filled in, then older. */
export function suggestKeep([a, b]: [Mergeable, Mergeable]): string {
  const more = filledIn(a) - filledIn(b)
  if (more !== 0) return more > 0 ? a.id : b.id
  return Date.parse(a.created_at ?? '') > Date.parse(b.created_at ?? '') ? b.id : a.id
}

/** What the person agrees to before a merge. */
export function mergeWarning(keep: Person, gone: Person): string {
  const kept = personName(keep)
  const other = personName(gone)
  const what =
    kept.toLowerCase() === other.toLowerCase()
      ? `Everything from the other ${kept} (${contactLine(gone)}) moves to this one.`
      : `Everything from ${other} moves to ${kept}.`
  return `${what} This can't be undone.`
}

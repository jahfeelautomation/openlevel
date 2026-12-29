// Wording and links for a contact's recap (workflows/contact-recap/CONTEXT.md). mobile/lib/recap.ts says the same.
import type { Recap, RecapLine, RecapSource } from '../../lib/api'

const PARTS = [
  ['who', 'Who they are'],
  ['happened', 'What happened'],
  ['next', 'What is next'],
] as const

export function recapParts(lines: RecapLine[]): { title: string; lines: RecapLine[] }[] {
  return PARTS.map(([part, title]) => ({ title, lines: lines.filter((l) => l.part === part) })).filter((p) => p.lines.length)
}

/** "Text, Jan 4", with the year only when it is another one. */
export function sourceName(source: RecapSource, now: Date = new Date()): string {
  if (!source.at) return source.label
  const at = new Date(source.at)
  const year = at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const }
  return `${source.label}, ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year })}`
}

export function recapNote(recap: Recap | null): string {
  if (!recap) return 'AI can write a short recap, with a link to where each line came from.'
  if (!recap.fresh) return 'Written by AI. Something changed since, so it may be out of date.'
  if (!recap.lines.length) return 'The AI found nothing it could back up with a record.'
  return 'Written by AI from the records below each line.'
}

/**
 * Where a source is kept: its own page, or its row on this one. `onPage` holds the activity rows shown here.
 * A source with a contact_id is being shown somewhere else, so it opens that contact at the right part.
 */
export function sourceLink(source: RecapSource, onPage: Set<string>): string {
  const row = `#activity-${source.id}`
  const away = source.contact_id ? `/contacts/${source.contact_id}` : ''
  switch (source.kind) {
    case 'message':
      return `/conversations/${source.conversation_id}`
    case 'call':
      return away ? away + row : onPage.has(source.id) ? row : '/calls'
    case 'note':
      return onPage.has(source.id) ? row : `${away}#contact-notes`
    case 'task':
      return `${away}#contact-tasks`
    case 'deal':
      return '/opportunities'
    case 'appointment':
      return '/calendars'
    case 'invoice':
      return '/payments/invoices'
    case 'details':
      return `${away}#contact-details`
  }
}

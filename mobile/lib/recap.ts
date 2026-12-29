/**
 * Wording for a contact's recap, the same as the website's src/features/contacts/recap.ts
 * (lib/same-as-web.test.ts keeps them the same), and the phone screen each source opens.
 */
export interface RecapSource {
  kind: 'details' | 'message' | 'call' | 'note' | 'task' | 'deal' | 'appointment' | 'invoice'
  id: string
  conversation_id?: string
  /** The contact it belongs to, when the source is shown away from that contact's page. */
  contact_id?: string
  label: string
  at: string | null
}

export interface RecapLine {
  part: 'who' | 'happened' | 'next'
  text: string
  sources: RecapSource[]
}

export interface Recap {
  lines: RecapLine[]
  written_at: string
  fresh: boolean
}

const PARTS = [
  ['who', 'Who they are'],
  ['happened', 'What happened'],
  ['next', 'What is next'],
] as const

export function recapParts(lines: RecapLine[]): { title: string; lines: RecapLine[] }[] {
  return PARTS.map(([part, title]) => ({ title, lines: lines.filter((l) => l.part === part) })).filter((p) => p.lines.length)
}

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

/** The screen a source opens. Null for a note, task or detail on the contact's own screen, which shows those itself. */
export function sourcePath(source: RecapSource): string | null {
  switch (source.kind) {
    case 'message':
      return `/conversation/${source.conversation_id}`
    case 'call':
      return '/calls'
    case 'deal':
      return `/deal/${source.id}`
    case 'appointment':
      return `/appointment/${source.id}`
    case 'invoice':
      return `/payments/${source.id}`
    default:
      return source.contact_id ? `/contact/${source.contact_id}` : null
  }
}

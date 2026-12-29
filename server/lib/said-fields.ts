import type { AnthropicTool } from './anthropic'

/** What a field is, as far as filling it in goes. */
export interface FieldKind { key: string; label: string; type: string; options: string[] }
export type FieldValue = string | number | boolean
/** A value the AI read in the customer's words. `quote` is those words. */
export interface SaidField { key: string; value: FieldValue; quote: string }

/** Words with case, curly quotes and spacing taken out, to check a quote against. */
export const plain = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()

const SPEAKER = /^(?:(Customer|User)|Business|AI|Assistant|Bot): /

/**
 * Only the customer's words may be quoted. A call written down on both sides has ours in it too: "Business" is us
 * (workflows/call-words), and "AI" is the voice agent, which names the customer "User". A line with no name goes on
 * from the one before it. Words with no names at all are a voicemail, so all theirs.
 */
export function theirWords(words: string): string {
  const lines = words.split('\n')
  if (!lines.some((line) => SPEAKER.test(line))) return words
  let theirs = false
  return lines
    .flatMap((line) => {
      const speaker = SPEAKER.exec(line)
      if (speaker) theirs = !!speaker[1]
      return theirs ? [line.slice(speaker?.[0].length ?? 0)] : []
    })
    .join('\n')
}

/** Turns words into the value a field can hold, or null when they do not fit it. A person's edit goes through here too. */
export function valueFor(field: FieldKind, raw: unknown): FieldValue | null {
  const words = typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? String(raw).trim() : ''
  if (!words) return null
  switch (field.type) {
    case 'number': {
      const n = Number(words.replace(/[$,\s]/g, ''))
      return /\d/.test(words) && Number.isFinite(n) ? n : null
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(words) && realDay(words) ? words : null
    case 'dropdown':
      return field.options.find((option) => option.trim().toLowerCase() === words.toLowerCase()) ?? null
    case 'checkbox':
      return /^(yes|true)$/i.test(words) ? true : /^(no|false)$/i.test(words) ? false : null
    default:
      return words.slice(0, 2000)
  }
}

function realDay(ymd: string): boolean {
  const day = new Date(`${ymd}T12:00:00Z`)
  return !Number.isNaN(+day) && day.toISOString().slice(0, 10) === ymd
}

/** The part of the AI's form that asks for field values. Not there at all for a business with no fields. */
export function fieldsAsked(fields: FieldKind[]): AnthropicTool['input_schema']['properties'] {
  if (!fields.length) return {}
  const kind = (f: FieldKind) =>
    f.type === 'dropdown' ? `one of: ${f.options.join(' / ')}` : f.type === 'checkbox' ? 'yes or no' : f.type === 'date' ? 'YYYY-MM-DD' : f.type === 'number' ? 'a number' : 'short words'
  return {
    fields: {
      type: 'array',
      description: `Facts the customer clearly said that belong in one of these fields. Leave out any field they did not talk about. The fields:\n${fields.map((f) => `${f.key} = ${f.label} (${kind(f)})`).join('\n')}`,
      items: {
        type: 'object',
        properties: {
          key: { type: 'string', enum: fields.map((f) => f.key) },
          value: { type: 'string' },
          quote: { type: 'string', description: 'The words of the customer that say this, copied exactly from one place.' },
        },
        required: ['key', 'value', 'quote'],
      },
    },
  }
}

/** Keeps only values that fit their field and that the customer really said. One per field, the last one said. */
export function saidFields(fields: FieldKind[], answer: unknown, wasSaid: (quote: string) => boolean): SaidField[] {
  const found = new Map<string, SaidField>()
  for (const item of Array.isArray(answer) ? answer : []) {
    const field = fields.find((f) => f.key === item?.key)
    const quote = typeof item?.quote === 'string' ? item.quote.trim().slice(0, 500) : ''
    const value = field ? valueFor(field, item.value) : null
    if (field && value !== null && quote.length > 1 && wasSaid(quote)) found.set(field.key, { key: field.key, value, quote })
  }
  return [...found.values()]
}

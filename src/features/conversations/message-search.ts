import type { FoundMessage } from '../../lib/api'

/** What to look for, or null while there are too few letters to look. */
export function wordsToFind(text: string): string | null {
  const words = text.trim()
  return words.length < 2 ? null : words
}

const LONGEST = 90

/** One line of a message: all of it when short, otherwise the part around the words that were searched. */
function around(body: string, words: string): string {
  const line = body.replace(/\s+/g, ' ').trim()
  if (line.length <= LONGEST) return line
  const at = Math.max(0, line.toLowerCase().indexOf(words.trim().toLowerCase()))
  const from = Math.max(0, Math.min(at - 30, line.length - LONGEST))
  const to = from + LONGEST
  return `${from > 0 ? '…' : ''}${line.slice(from, to).trim()}${to < line.length ? '…' : ''}`
}

/** One found message as a row in the inbox. */
export function foundRow(found: FoundMessage, words: string) {
  return {
    id: found.message_id,
    path: `/conversations/${found.conversation_id}`,
    who: found.contact_name ?? 'Unknown contact',
    what: `${found.direction === 'outbound' ? 'You: ' : ''}${around(found.body, words)}`,
  }
}

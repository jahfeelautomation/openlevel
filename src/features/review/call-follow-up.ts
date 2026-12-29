const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])

/** What waits on a person, for the Today page, or null for nothing. */
export function waitingLine(replies: number, calls: number): string | null {
  return [...count(replies, 'AI reply', 'AI replies'), ...count(calls, 'note', 'notes')].join(' and ') || null
}

const dayLine = (at: string) => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export const callLine = (direction: string, at: string): string => `${direction === 'inbound' ? 'They called' : 'You called'}, ${dayLine(at)}`

/** Where a suggestion came from, and when. */
export const sourceLine = (item: { source: string; direction: string; called_at: string }): string =>
  item.source === 'messages' ? `They wrote, ${dayLine(item.called_at)}` : callLine(item.direction, item.called_at)

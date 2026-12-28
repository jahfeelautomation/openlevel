const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])

/** What waits on a person, for the Today page, or null for nothing. */
export function waitingLine(replies: number, calls: number): string | null {
  return [...count(replies, 'AI reply', 'AI replies'), ...count(calls, 'call note', 'call notes')].join(' and ') || null
}

export function callLine(direction: string, at: string): string {
  const day = new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return `${direction === 'inbound' ? 'They called' : 'You called'}, ${day}`
}

import { expect, test } from 'vitest'
import { callLine, sourceLine, waitingLine } from './call-follow-up'

test('Today says how many replies and notes wait on a person', () => {
  expect(waitingLine(0, 0)).toBeNull()
  expect(waitingLine(1, 0)).toBe('1 AI reply')
  expect(waitingLine(2, 1)).toBe('2 AI replies and 1 note')
  expect(waitingLine(0, 3)).toBe('3 notes')
})

test('the card says a suggestion came from a conversation', () => {
  const at = '2027-01-04T17:00:00Z'
  expect(sourceLine({ source: 'messages', direction: 'inbound', called_at: at })).toMatch(/^They wrote, Jan 4/)
  expect(sourceLine({ source: 'call', direction: 'outbound', called_at: at })).toBe(callLine('outbound', at))
})

test('the card says who called whom', () => {
  expect(callLine('inbound', '2027-01-04T17:00:00Z')).toMatch(/^They called, Jan 4/)
  expect(callLine('outbound', '2027-01-04T17:00:00Z')).toMatch(/^You called, Jan 4/)
})

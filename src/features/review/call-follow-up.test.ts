import { expect, test } from 'vitest'
import { callLine, waitingLine } from './call-follow-up'

test('Today says how many replies and call notes wait on a person', () => {
  expect(waitingLine(0, 0)).toBeNull()
  expect(waitingLine(1, 0)).toBe('1 AI reply')
  expect(waitingLine(2, 1)).toBe('2 AI replies and 1 call note')
  expect(waitingLine(0, 3)).toBe('3 call notes')
})

test('the card says who called whom', () => {
  expect(callLine('inbound', '2027-01-04T17:00:00Z')).toMatch(/^They called, Jan 4/)
  expect(callLine('outbound', '2027-01-04T17:00:00Z')).toMatch(/^You called, Jan 4/)
})

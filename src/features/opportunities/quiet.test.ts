import { expect, test } from 'vitest'
import { quietText } from './quiet'

const now = new Date('2027-01-20T12:00:00Z')

test('it counts whole days since the last contact', () => {
  expect(quietText('2027-01-12T13:00:00Z', now)).toBe('No contact for 7 days')
  expect(quietText('2027-01-12T11:00:00Z', now)).toBe('No contact for 8 days')
  expect(quietText('2026-10-12T11:00:00Z', now)).toBe('No contact for 100 days')
})

test('a deal that is not quiet says nothing', () => {
  expect(quietText(null, now)).toBeNull()
  expect(quietText(undefined, now)).toBeNull()
})

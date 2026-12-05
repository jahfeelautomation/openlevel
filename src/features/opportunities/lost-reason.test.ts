import { expect, test } from 'vitest'
import { lostText } from './lost-reason'

// Contract: workflows/deal-lost-reason/CONTEXT.md, rule 9.
test('the card says why a deal was lost, or just Lost with no reason', () => {
  expect(lostText({ status: 'lost', lost_reason: 'Went with another buyer' })).toBe('Lost: Went with another buyer')
  expect(lostText({ status: 'lost', lost_reason: null })).toBe('Lost')
  expect(lostText({ status: 'lost', lost_reason: '  ' })).toBe('Lost')
  expect(lostText({ status: 'open', lost_reason: 'Price' })).toBeNull()
  expect(lostText({ status: 'won', lost_reason: null })).toBeNull()
})

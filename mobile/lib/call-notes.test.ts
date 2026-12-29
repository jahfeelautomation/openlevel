import { expect, test } from 'vitest'
import { answerFor, dueAt } from './call-notes'

test('the suggested day becomes 9 in the morning on this phone, or no date', () => {
  expect(dueAt('2027-01-06')).toEqual(new Date(2027, 0, 6, 9, 0))
  expect(dueAt(null)).toBeNull()
})

test('only what the person kept is saved', () => {
  const due = new Date(2027, 0, 6, 9, 0)
  expect(answerFor(' Gutter loose ', ' ', due)).toEqual({ note: 'Gutter loose', nextStep: null, dueAt: null, fields: {} })
  expect(answerFor('', 'Call Sam', due)).toEqual({ note: null, nextStep: 'Call Sam', dueAt: due.toISOString(), fields: {} })
  expect(answerFor('', 'Call Sam', null)).toEqual({ note: null, nextStep: 'Call Sam', dueAt: null, fields: {} })
  expect(answerFor(' ', '', due)).toBeNull()
})

import { expect, test } from 'vitest'
import * as web from '../../src/features/review/suggested-fields'
import { answerFor } from './call-notes'
import { changedFields, foundLine, keptFields, startingValues, valueText } from './custom-fields'

test('suggested values read and start the same as on the website', () => {
  for (const value of [true, false, 2400, 'Metal', null, undefined, '']) expect(valueText(value)).toBe(web.valueText(value))
  const fields = [{ key: 'roof', value: 'Metal' }, { key: 'dog', value: false }]
  expect(startingValues(fields)).toEqual(web.startingValues(fields))
  expect(keptFields({ roof: ' Metal ', dog: ' ' })).toEqual(web.keptFields({ roof: ' Metal ', dog: ' ' }))
  const found = { source: 'Text', at: '2026-12-01T18:00:00.000Z' }
  expect(foundLine(found)).toBe(web.foundLine(found))
})

test('only the boxes a person changed are saved, and an emptied one clears its field', () => {
  const field = (key: string, type: 'text' | 'number' | 'checkbox') => ({ key, type, label: key, options: [] })
  const fields = [field('gate', 'text'), field('size', 'number'), field('dog', 'checkbox'), field('cat', 'checkbox')]
  const held = { gate: '1177', size: 2400, dog: true }
  expect(changedFields(fields, held, { gate: '1177', size: '2400', dog: 'Yes', cat: '' })).toEqual([])
  expect(changedFields(fields, held, { gate: ' ', size: '2,500', dog: 'No', cat: 'Yes' })).toEqual([
    { key: 'gate', value: null }, { key: 'size', value: '2,500' }, { key: 'dog', value: false }, { key: 'cat', value: true },
  ])
})

test('a suggestion can be approved for its fields alone', () => {
  expect(answerFor('', '', null, { roof: 'Metal' })).toEqual({ note: null, nextStep: null, dueAt: null, fields: { roof: 'Metal' } })
  expect(answerFor('', '', null, { roof: ' ' })).toBeNull()
})

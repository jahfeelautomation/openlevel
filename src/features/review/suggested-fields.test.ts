import { expect, test } from 'vitest'
import { foundLine, keptFields, startingValues, valueText } from './suggested-fields'

const field = (key: string, value: string | number | boolean) => ({ key, value })

test('a value reads as words', () => {
  expect([valueText(true), valueText(false), valueText(2400), valueText('Metal')]).toEqual(['Yes', 'No', '2400', 'Metal'])
  expect([valueText(null), valueText(undefined), valueText('')]).toEqual(['', '', ''])
})

test('every suggested value starts in its box, and an emptied box is left out', () => {
  const start = startingValues([field('roof', 'Metal'), field('size', 2400), field('dog', false)])
  expect(start).toEqual({ roof: 'Metal', size: '2400', dog: 'No' })
  expect(keptFields({ ...start, size: ' ', roof: ' Shingle ' })).toEqual({ roof: 'Shingle', dog: 'No' })
})

test('a found value says where and when it was said', () => {
  expect(foundLine({ source: 'Text', at: new Date(2026, 11, 1, 12).toISOString() })).toBe('Text, Dec 1, 2026')
})

import { expect, test } from 'vitest'
import { fitWithin } from './card-photo'

test('a big photo is made smaller by its longest side, so it keeps its shape', () => {
  expect(fitWithin(1600, 4080, 3060)).toEqual({ width: 1600 })
  expect(fitWithin(1600, 3060, 4080)).toEqual({ height: 1600 })
})

test('a small photo is left as it is', () => {
  expect(fitWithin(1600, 1200, 900)).toBeNull()
  expect(fitWithin(1600, 1600, 1600)).toBeNull()
})

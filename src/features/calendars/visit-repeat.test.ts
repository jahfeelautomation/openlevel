import { describe, expect, test } from 'vitest'
import { liveCount } from './appointment-meta'
import { canCancelRest, repeatOf } from './visit-repeat'

describe('repeating visits on the website', () => {
  test('a visit that does not repeat sends no repeat', () => {
    expect(repeatOf('', 6)).toBeUndefined()
  })

  test('a repeat carries how often and how many', () => {
    expect(repeatOf('week', 6)).toEqual({ every: 'week', times: 6 })
  })

  test('only a live visit of a repeat can cancel the rest', () => {
    const visit = { series_id: 's1', status: 'scheduled', arrived_at: null } as const
    expect(canCancelRest(visit)).toBe(true)
    expect(canCancelRest({ ...visit, series_id: null })).toBe(false)
    expect(canCancelRest({ ...visit, status: 'cancelled' })).toBe(false)
    expect(canCancelRest({ ...visit, arrived_at: '2030-03-04T15:00:00.000Z' })).toBe(false)
  })

  test('a cancelled visit is not counted as upcoming', () => {
    expect(liveCount([{ status: 'scheduled' }, { status: 'cancelled' }, { status: 'confirmed' }])).toBe(2)
  })
})

import { describe, expect, it } from 'vitest'
import { at, dayChoices, monthDays, nextMonth, nextSlot, timeChoices } from './when'

const now = new Date(2026, 11, 30, 14, 7)

describe('picking a day', () => {
  it('starts today and crosses into the new year', () => {
    const days = dayChoices(now, 4)
    expect(days.map((d) => d.label)).toEqual(['Today', 'Tomorrow', 'Fri, Jan 1', 'Sat, Jan 2'])
    expect(days.map((d) => d.id)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
  })
  it('keeps a day that is already chosen even when it has passed or is far off', () => {
    expect(dayChoices(now, 2, new Date(2026, 11, 1, 9)).map((d) => d.id)).toEqual(['2026-12-01', '2026-12-30', '2026-12-31'])
    expect(dayChoices(now, 2, new Date(2027, 5, 1, 9)).map((d) => d.id)).toEqual(['2026-12-30', '2026-12-31', '2027-06-01'])
    expect(dayChoices(now, 2, now)).toHaveLength(2)
  })
})

describe('picking a time', () => {
  it('offers the whole day in steps', () => {
    const times = timeChoices(30)
    expect(times).toHaveLength(48)
    expect(times[0]).toEqual({ id: '00:00', label: '12:00 AM' })
    expect(times[27]).toEqual({ id: '13:30', label: '1:30 PM' })
  })
  it('keeps an odd time that is already set', () => {
    expect(timeChoices(30, new Date(2026, 11, 30, 9, 10)).slice(18, 21).map((t) => t.id)).toEqual(['09:00', '09:10', '09:30'])
  })
})

it('puts a day and a time together in the phone\'s own time zone', () => {
  expect(at('2027-01-02', '13:30').getTime()).toBe(new Date(2027, 0, 2, 13, 30).getTime())
})

it('suggests the next free half hour', () => {
  expect(nextSlot(now, 30)).toEqual(new Date(2026, 11, 30, 14, 30))
  expect(nextSlot(new Date(2026, 11, 31, 23, 45), 30)).toEqual(new Date(2027, 0, 1, 0, 0))
})

describe('a month to pick a day from', () => {
  it('starts on Sunday and leaves the days before the first empty', () => {
    const june = monthDays('2026-06')
    expect(june.slice(0, 3)).toEqual(['', '2026-06-01', '2026-06-02'])
    expect(june.length % 7).toBe(0)
    expect(june.filter(Boolean)).toHaveLength(30)
  })
  it('moves across a year', () => {
    expect(nextMonth('2026-12', 1)).toBe('2027-01')
    expect(nextMonth('2027-01', -1)).toBe('2026-12')
  })
})

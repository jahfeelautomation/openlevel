import { describe, expect, it } from 'vitest'
import { agenda, lengthChoices, nextSteps, statusLabel } from './appointments'

const now = new Date(2026, 11, 27, 14, 0)
const visit = (id: string, start: Date, status = 'scheduled') => ({
  id, status, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3600e3).toISOString(),
})

describe('nextSteps', () => {
  it('offers to confirm or cancel a booking that has not happened', () => {
    expect(nextSteps(visit('a', new Date(2026, 11, 28, 9)), now)).toEqual(['confirmed', 'cancelled'])
  })
  it('does not offer to confirm twice', () => {
    expect(nextSteps(visit('a', new Date(2026, 11, 28, 9), 'confirmed'), now)).toEqual(['cancelled'])
  })
  it('asks how it went once it has started', () => {
    expect(nextSteps(visit('a', new Date(2026, 11, 27, 13)), now)).toEqual(['completed', 'no_show', 'cancelled'])
  })
  it('offers only to put a cancelled one back when its time is still ahead', () => {
    expect(nextSteps(visit('a', new Date(2026, 11, 28, 9), 'cancelled'), now)).toEqual(['scheduled'])
    expect(nextSteps(visit('a', new Date(2026, 11, 26, 9), 'cancelled'), now)).toEqual([])
  })
  it('lets a wrong result be corrected', () => {
    expect(nextSteps(visit('a', new Date(2026, 11, 26, 9), 'completed'), now)).toEqual(['no_show'])
    expect(nextSteps(visit('a', new Date(2026, 11, 26, 9), 'no_show'), now)).toEqual(['completed'])
  })
})

describe('statusLabel', () => {
  it('uses everyday words', () => {
    expect(['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'].map(statusLabel))
      .toEqual(['Booked', 'Confirmed', 'Done', 'Cancelled', 'No show'])
  })
})

describe('agenda', () => {
  const list = [
    visit('tomorrow', new Date(2026, 11, 28, 9)),
    visit('running', new Date(2026, 11, 27, 13, 30)),
    visit('early', new Date(2026, 11, 28, 8)),
    visit('past', new Date(2026, 11, 26, 9)),
    visit('older', new Date(2026, 11, 20, 9)),
  ]
  const ids = (days: { data: { id: string }[] }[]) => days.map((d) => d.data.map((a) => a.id))
  it('shows what is coming by day, with one still running included', () => {
    expect(ids(agenda(list, now, 'coming'))).toEqual([['running'], ['early', 'tomorrow']])
  })
  it('shows the past newest day first', () => {
    expect(ids(agenda(list, now, 'past'))).toEqual([['past'], ['older']])
  })
  it('keeps cancelled ones out of what is coming', () => {
    expect(agenda([visit('x', new Date(2026, 11, 28, 9), 'cancelled')], now, 'coming')).toEqual([])
    expect(ids(agenda([visit('x', new Date(2026, 11, 28, 9), 'cancelled')], now, 'past'))).toEqual([['x']])
  })
})

describe('lengthChoices', () => {
  it('always includes the length the calendar uses', () => {
    expect(lengthChoices(45).map((c) => c.id)).toEqual(['15', '30', '45', '60', '90', '120', '180', '240'])
    expect(lengthChoices(75).map((c) => c.id)).toContain('75')
  })
  it('writes lengths the way people say them', () => {
    expect(lengthChoices(30).map((c) => c.label)).toEqual(['15 min', '30 min', '45 min', '1 hour', '1.5 hours', '2 hours', '3 hours', '4 hours'])
    expect(lengthChoices(75).find((c) => c.id === '75')?.label).toBe('1 hour 15 min')
  })
})

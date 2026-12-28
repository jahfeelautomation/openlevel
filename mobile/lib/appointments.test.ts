import { describe, expect, it } from 'vitest'
import { agenda, bookLabel, canCancelRest, checkInStep, checkInText, lengthChoices, nextSteps, repeatOf, statusLabel, visitLine, visitPerson } from './appointments'
import { timeLabel } from './format'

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

describe('checking in at a visit', () => {
  const at = (hour: number, minute = 0, day = 27) => new Date(2026, 11, day, hour, minute)
  const checked = (arrived: Date | null, left: Date | null = null, status = 'confirmed', start = at(14)) => ({
    ...visit('a', start, status),
    arrived_at: arrived?.toISOString() ?? null,
    left_at: left?.toISOString() ?? null,
    arrived_by_name: 'AL',
  })

  it('offers "I\'m here" all day long on the day of the visit', () => {
    expect(checkInStep(checked(null), at(8))).toBe('arrive')
    expect(checkInStep(checked(null), at(19))).toBe('arrive')
    expect(checkInStep(checked(null), at(14, 0, 26))).toBeNull()
    expect(checkInStep(checked(null), at(14, 0, 28))).toBeNull()
  })

  it('does not offer it for a visit that is off or already finished', () => {
    for (const status of ['cancelled', 'no_show', 'completed']) {
      expect(checkInStep(checked(null, null, status), now)).toBeNull()
    }
  })

  it('offers "I\'m leaving" after someone arrived, even past midnight, and nothing after they left', () => {
    expect(checkInStep(checked(at(14)), at(15))).toBe('leave')
    expect(checkInStep(checked(at(23)), at(1, 0, 28))).toBe('leave')
    expect(checkInStep(checked(at(14), at(15)), at(16))).toBeNull()
  })

  it('says who arrived and when, and how long they stayed', () => {
    expect(checkInText(checked(null))).toBeNull()
    expect(checkInText(checked(at(14, 2)))).toBe(`AL arrived at ${timeLabel(at(14, 2).toISOString())}`)
    expect(checkInText(checked(at(14, 2), at(14, 50)))).toBe(
      `AL arrived at ${timeLabel(at(14, 2).toISOString())}, left at ${timeLabel(at(14, 50).toISOString())} (48 min)`,
    )
  })

  it('still reads well for a removed teammate and a very short stop', () => {
    expect(checkInText({ ...checked(at(14)), arrived_by_name: null })).toBe(`Arrived at ${timeLabel(at(14).toISOString())}`)
    expect(checkInText(checked(at(14), at(14)))).toMatch(/\(under a minute\)$/)
  })
})

describe('who is doing a visit', () => {
  it('names the person, or says nobody is picked', () => {
    expect(visitPerson({ assignee_name: 'AL' })).toBe('AL is doing this visit')
    expect(visitPerson({ assignee_name: null })).toBe('Nobody is picked for this visit')
    expect(visitPerson({})).toBe('Nobody is picked for this visit')
  })

  it('shows the time, the customer, the person and an unusual status in the list', () => {
    const booked = visit('a', new Date(2026, 11, 28, 9, 0))
    const time = `${timeLabel(booked.starts_at)} to ${timeLabel(booked.ends_at)}`
    expect(visitLine({ ...booked, contact_name: 'Sam Smith', assignee_name: 'AL' })).toBe(`${time} · Sam Smith · with AL`)
    expect(visitLine({ ...booked, contact_name: null, assignee_name: null })).toBe(time)
    expect(visitLine({ ...booked, status: 'no_show', contact_name: 'Sam Smith' })).toBe(`${time} · Sam Smith · No show`)
  })
})

describe('repeating visits', () => {
  it('sends a repeat only when one is picked', () => {
    expect(repeatOf('', '4')).toEqual({})
    expect(repeatOf('two_weeks', '4')).toEqual({ repeat: { every: 'two_weeks', times: 4 } })
  })

  it('says on the button how many visits it books', () => {
    expect(bookLabel('', '4')).toBe('Book it')
    expect(bookLabel('week', '4')).toBe('Book 4 visits')
  })

  it('offers to cancel the later ones only on a visit of a repeat that nobody has arrived at', () => {
    const one = { ...visit('a', new Date(2026, 11, 28, 9)), series_id: 's', arrived_at: null }
    expect(canCancelRest(one)).toBe(true)
    expect(canCancelRest({ ...one, status: 'confirmed' })).toBe(true)
    expect(canCancelRest({ ...one, series_id: null })).toBe(false)
    expect(canCancelRest({ ...one, status: 'completed' })).toBe(false)
    expect(canCancelRest({ ...one, arrived_at: one.starts_at })).toBe(false)
  })
})

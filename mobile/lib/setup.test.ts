import { describe, expect, test } from 'vitest'
import { count } from './format'
import { phoneLabel } from './people'
import { changesTo, dayHours, emptyIsNone, fullNumber, hoursLine, HOURS, setDay, SWITCHES, withNumbers } from './setup'

describe('counting words', () => {
  test('one thing is not many', () => {
    expect(count(1, 'like')).toBe('1 like')
    expect(count(0, 'like')).toBe('0 likes')
    expect(count(2, 'reply', 'replies')).toBe('2 replies')
  })
})

describe('phone numbers typed by a person', () => {
  test('a US number is given its country code', () => {
    expect(fullNumber('(404) 555-0173')).toBe('+14045550173')
    expect(fullNumber('1 404 555 0173')).toBe('+14045550173')
  })
  test('a number with a plus is kept', () => expect(fullNumber('+44 20 7946 0958')).toBe('+442079460958'))
  test('empty clears it', () => expect(fullNumber('  ')).toBe(''))
  test('a wrong number is refused, never guessed', () => {
    expect(fullNumber('555-0173')).toBeNull()
    expect(fullNumber('+1 404 call me')).toBeNull()
    expect(fullNumber('+0404555017')).toBeNull()
  })
  test('it reads back the way people write it, and a foreign number is never dressed up as a US one', () => {
    expect(phoneLabel('+14045550173')).toBe('(404) 555-0173')
    expect(phoneLabel('+6561234567')).toBe('+6561234567')
  })
})

describe('only what changed is sent', () => {
  test('untouched settings stay out, so an old screen cannot undo a newer choice', () => {
    expect(changesTo({ a: 'x', b: 'y' }, { a: 'x', b: 'z' })).toEqual({ b: 'z' })
  })
  test('a list that reads the same has not changed', () => {
    expect(changesTo({ facts: ['a'] }, { facts: ['a'] })).toEqual({})
  })
})

describe('opening hours', () => {
  test('no hours means always open', () => expect(hoursLine(null)).toBe('Always open'))
  test('choosing hours for one day leaves the other days open all day', () => {
    const next = setDay(null, 'sat', null)
    expect(next.sat).toBeNull()
    expect(next.mon).toEqual(['00:00', '24:00'])
  })
  test('a day that was never set is closed, the way the server reads it', () => {
    expect(dayHours({ mon: ['09:00', '17:00'] }, 'tue')).toBeNull()
  })
  test('it says how many days are open', () => {
    expect(hoursLine({ mon: ['09:00', '17:00'], tue: ['09:00', '17:00'], wed: null })).toBe('Open 2 days a week')
  })
})

describe('phone switches', () => {
  test('every switch the server knows is here, each saying what turning it on does', () => {
    expect(SWITCHES.map((s) => s.id).sort()).toEqual(['agent_may_call', 'agent_may_text', 'dialer', 'inbound_calls', 'numbers', 'texting'])
    for (const s of SWITCHES) expect(s.ask.length).toBeGreaterThan(20)
  })
})

describe('what was typed, made ready to save', () => {
  test('an emptied box is saved as nothing', () => expect(emptyIsNone({ a: '  ', b: ' x ', on: false })).toEqual({ a: null, b: 'x', on: false }))
  test('phone boxes are saved with a country code, and only the ones that changed', () => {
    expect(withNumbers({ smsFrom: '(404) 555-0173', fromName: 'Al' }, { smsFrom: 'Text from', leadAlertTo: 'Your cell' })).toEqual({ smsFrom: '+14045550173', fromName: 'Al' })
    expect(withNumbers({ leadAlertTo: '' }, { leadAlertTo: 'Your cell' })).toEqual({ leadAlertTo: null })
  })
  test('a wrong number says which box is wrong', () => {
    expect(() => withNumbers({ leadAlertTo: '555' }, { leadAlertTo: 'Your cell' })).toThrow('Your cell is not a full phone number')
  })
})

describe('times to pick from', () => {
  test('every half hour, ending at midnight', () => {
    expect(HOURS[0]).toEqual({ id: '00:00', label: '12:00 AM' })
    expect(HOURS.find((h) => h.id === '17:30')?.label).toBe('5:30 PM')
    expect(HOURS.at(-1)).toEqual({ id: '24:00', label: 'Midnight' })
  })
})

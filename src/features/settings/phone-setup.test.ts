import { describe, expect, it } from 'vitest'
import * as app from '../../../mobile/lib/setup'
import { formatPhone } from '../../lib/utils'
import * as web from './phone-setup'

describe('the phone settings are the same on the website and in the app', () => {
  it('names the switches, days and hours alike', () => {
    expect(web.SWITCHES).toEqual(app.SWITCHES)
    expect(web.DAYS).toEqual(app.DAYS)
    expect(web.HOURS).toEqual(app.HOURS)
  })
  it('reads a typed number alike', () => {
    for (const typed of ['', '  ', '(404) 555-0173', '1 404 555 0173', '+44 20 7946 0958', '555-0173', '+1 404 call me', '+0404555017']) expect(web.fullNumber(typed)).toBe(app.fullNumber(typed))
  })
  it('sets one day alike, and never closes the rest of the week', () => {
    const none = { hours: null }
    for (const hours of [none.hours, { mon: ['09:00', '17:00'] as [string, string] }]) {
      expect(web.setDay(hours, 'sat', ['10:00', '14:00'])).toEqual(app.setDay(hours, 'sat', ['10:00', '14:00']))
      expect(web.dayHours(hours, 'mon')).toEqual(app.dayHours(hours, 'mon'))
    }
  })
  it('sends only what changed', () => {
    expect(web.changesTo({ a: 'x', b: [1] }, { a: 'y', b: [1] })).toEqual({ a: 'y' })
  })
})

describe('answersToSave', () => {
  const saved: web.Answering = { forwardTo: null, timezone: 'America/New_York', hours: null, greeting: 'Hi', record: { on: false, notice: '' }, transcribe: { on: false }, textBack: { on: false, message: '' } }

  it('gives the phone to ring its country code, and an emptied box clears it', () => {
    expect(web.answersToSave(saved, { ...saved, forwardTo: '(404) 555-0173' })).toEqual({ forwardTo: '+14045550173' })
    expect(web.answersToSave({ ...saved, forwardTo: '+14045550173' }, { ...saved, forwardTo: '' })).toEqual({ forwardTo: null })
  })
  it('refuses half a number', () => {
    expect(() => web.answersToSave(saved, { ...saved, forwardTo: '555-0173' })).toThrow('not a full phone number')
  })
  it('never records or writes down a call without words for the notice', () => {
    expect(() => web.answersToSave(saved, { ...saved, record: { on: true, notice: ' ' } })).toThrow('notice')
    expect(() => web.answersToSave(saved, { ...saved, transcribe: { on: true } })).toThrow('notice')
  })
  it('needs the words for a missed-call text', () => {
    expect(() => web.answersToSave(saved, { ...saved, textBack: { on: true, message: '' } })).toThrow('missed call')
  })
  it('sends the notice along with turning calls into text', () => {
    const next = { ...saved, record: { on: false, notice: 'This call is written down.' }, transcribe: { on: true } }
    expect(web.answersToSave(saved, next)).toEqual({ record: next.record, transcribe: { on: true } })
  })
})

describe('formatPhone', () => {
  it('never dresses up a foreign number as a US one', () => {
    expect(formatPhone('+14045550173')).toBe('(404) 555-0173')
    expect(formatPhone('+6561234567')).toBe('+6561234567')
  })
})

describe('numbersToMove', () => {
  it('takes one on each line, or with commas', () => {
    expect(web.numbersToMove('(404) 555-0173\n404-555-0174, ')).toEqual(['+14045550173', '+14045550174'])
  })
  it('names the one that is wrong, and refuses an empty box', () => {
    expect(() => web.numbersToMove('(404) 555-0173\n555')).toThrow('555 is not a full phone number')
    expect(() => web.numbersToMove(' ')).toThrow('Type the number')
  })
})

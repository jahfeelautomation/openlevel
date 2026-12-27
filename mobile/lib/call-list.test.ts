import { describe, expect, it } from 'vitest'
import { callDays, callRow, type CallItem } from './call-list'

const call = (over: Partial<CallItem>): CallItem => ({
  id: 'k1', contact_id: 'c1', contact_name: 'Dana Reed', direction: 'inbound', from_number: '+15035550111', to_number: '+15035550100',
  status: 'completed', duration_seconds: 65, recording_url: null, transcript: null, summary: null, created_at: '2026-12-27T18:00:00Z', ...over,
})

describe('one call in the list', () => {
  it('says who, which way, and how long', () => {
    expect(callRow(call({}))).toEqual({ who: 'Dana Reed', what: 'They called, 1 min 5 sec', missed: false, voicemail: false, playable: false })
    expect(callRow(call({ direction: 'outbound', duration_seconds: 40 })).what).toBe('You called, 40 sec')
  })
  it('marks a call nobody picked up as missed', () => {
    for (const status of ['no-answer', 'busy', 'failed']) expect(callRow(call({ status, duration_seconds: 0 }))).toMatchObject({ what: 'Missed call', missed: true })
  })
  it('does not call your own unanswered call missed', () => {
    expect(callRow(call({ direction: 'outbound', status: 'no-answer', duration_seconds: null }))).toMatchObject({ what: 'You called, no answer', missed: false })
    expect(callRow(call({ direction: 'outbound', status: 'busy', duration_seconds: null })).what).toBe('You called, line was busy')
    expect(callRow(call({ direction: 'outbound', status: 'failed', duration_seconds: null })).what).toBe('You called, it did not go through')
  })
  it('shows a voicemail as one, ready to play when there is a recording', () => {
    expect(callRow(call({ status: 'voicemail', recording_url: 'https://x' }))).toMatchObject({ what: 'Left a voicemail', voicemail: true, missed: true, playable: true })
  })
  it('shows a call still going', () => {
    expect(callRow(call({ status: 'in-progress', duration_seconds: null })).what).toBe('They are calling now')
    expect(callRow(call({ status: 'ringing', direction: 'outbound', duration_seconds: null })).what).toBe('Calling now')
  })
  it('names a stranger by number, and says when the number is hidden', () => {
    expect(callRow(call({ contact_name: null })).who).toBe('(503) 555-0111')
    expect(callRow(call({ contact_name: null, direction: 'outbound' })).who).toBe('(503) 555-0100')
    expect(callRow(call({ contact_name: '+15035550111' })).who).toBe('(503) 555-0111')
    expect(callRow(call({ contact_name: null, from_number: null })).who).toBe('Hidden number')
  })
})

describe('the list by day', () => {
  const now = new Date('2026-12-27T20:00:00')
  const list = [
    call({ id: 'a', created_at: new Date('2026-12-27T18:00:00').toISOString() }),
    call({ id: 'b', status: 'no-answer', created_at: new Date('2026-12-27T09:00:00').toISOString() }),
    call({ id: 'c', status: 'voicemail', created_at: new Date('2026-12-26T09:00:00').toISOString() }),
  ]
  it('groups by day in the order given', () => {
    expect(callDays(list, now, 'all').map((day) => [day.title, day.data.map((one) => one.id)])).toEqual([['Today', ['a', 'b']], ['Yesterday', ['c']]])
  })
  it('shows only missed calls or only voicemails when asked', () => {
    expect(callDays(list, now, 'missed').flatMap((day) => day.data.map((one) => one.id))).toEqual(['b', 'c'])
    expect(callDays(list, now, 'voicemail').flatMap((day) => day.data.map((one) => one.id))).toEqual(['c'])
  })
})

import { describe, expect, it } from 'vitest'
import { callEnded, callLine, callNumber, callProblem, callStep, dialled, incomingCall, newRef, nextSound, outgoingCall, personWith, reached, pressKey, type LiveCall } from './live-call'

const out = () => outgoingCall({ ref: 'abcdefghij12', locationId: 'loc', to: '+14045550173', name: 'Taylor Reed', contactId: 'c1' })
const step = (call: LiveCall, ...events: Parameters<typeof callStep>[1][]) => events.reduce(callStep, call)

describe('a call placed in the app', () => {
  it('goes from calling to a running clock to finished', () => {
    let call = out()
    expect(callLine(call, 0)).toBe('Calling')
    call = step(call, { type: 'connected', at: 10_000 })
    expect(callLine(call, 10_000)).toBe('0:00')
    expect(callLine(call, 10_000 + 65_000)).toBe('1:05')
    expect(callLine(call, 10_000 + 3_725_000)).toBe('1:02:05')
    call = step(call, { type: 'ended', at: 75_000 })
    expect(callEnded(call)).toBe(true)
    expect(callLine(call, 999_000)).toBe('Call ended, 1:05')
  })

  it('keeps the clock running through a weak signal, and says so', () => {
    const call = step(out(), { type: 'connected', at: 0 }, { type: 'reconnecting' })
    expect(callLine(call, 5000)).toBe('Weak signal, reconnecting')
    expect(callLine(step(call, { type: 'connected', at: 9000 }), 10_000)).toBe('0:10')
  })

  it('shows hold and mute, and hold wins on the line', () => {
    const call = step(out(), { type: 'connected', at: 0 }, { type: 'muted', on: true })
    expect(callLine(call, 5000)).toBe('0:05, muted')
    expect(callLine(step(call, { type: 'held', on: true }), 5000)).toBe('On hold, 0:05')
  })

  it('stays finished, whatever arrives late', () => {
    const call = step(out(), { type: 'ended', at: 0 })
    expect(step(call, { type: 'connected', at: 5 }, { type: 'reconnecting' })).toBe(call)
  })

  it('says why a call failed, and keeps it when the end follows', () => {
    const call = step(out(), { type: 'failed', why: 'No signal.' }, { type: 'ended', at: 4 })
    expect(callLine(call, 5)).toBe('No signal.')
  })
})

describe('a call that comes in', () => {
  it('knows the contact and the business the server named', () => {
    expect(incomingCall({ from: '+14045550173', told: { name: 'Taylor Reed', contactId: 'c1', locationId: 'loc' } }))
      .toMatchObject({ direction: 'in', who: 'Taylor Reed', contactId: 'c1', locationId: 'loc', number: '+14045550173', ref: null })
  })

  it('shows the number of someone who is not a contact, and says when it is hidden', () => {
    expect(incomingCall({ from: '+14045550173', told: {} })).toMatchObject({ who: '(404) 555-0173', contactId: null, locationId: null })
    expect(incomingCall({ from: '+14045550173', told: { name: '+14045550173' } }).who).toBe('(404) 555-0173')
    expect(incomingCall({ from: 'anonymous', told: {} }).who).toBe('Hidden number')
  })
})

describe('the keypad', () => {
  it('builds a number, shows it the American way, and takes digits away again', () => {
    const typed = '4045550173'.split('').reduce(pressKey, '')
    expect(dialled(typed)).toBe('(404) 555-0173')
    expect(callNumber(typed)).toBe('+14045550173')
    expect(pressKey(typed, 'back')).toBe('404555017')
    expect(pressKey('', 'back')).toBe('')
  })

  it('takes a plus only at the start, and never calls half a number', () => {
    expect(pressKey('', '+')).toBe('+')
    expect(pressKey('4', '+')).toBe('4')
    expect(callNumber('404555')).toBeNull()
    expect(callNumber('')).toBeNull()
    expect(callNumber('*67')).toBeNull()
  })

  it('never lets an emergency number look like it can be called here', () => {
    for (const number of ['911', '988', '112']) expect(callNumber(number)).toBeNull()
  })
})

it('gives every call its own reference, in the form the server takes', () => {
  const refs = Array.from({ length: 50 }, newRef)
  for (const ref of refs) expect(ref).toMatch(/^[A-Za-z0-9_-]{10,40}$/)
  expect(new Set(refs).size).toBe(50)
})

it('explains a failed call in plain words', () => {
  expect(callProblem({ code: 31401, message: 'x' })).toBe('OpenLevel cannot use the microphone. Allow it in your phone settings, then call again.')
  expect(callProblem({ code: 53405, message: 'x' })).toBe('No connection. Check your signal and call again.')
  expect(callProblem({ code: 20104, message: 'x' })).toBe('The call timed out before it started. Call again.')
  expect(callProblem(new Error('Something odd'))).toBe('The call could not go through. Try again in a moment.')
})

describe('the speaker button', () => {
  const [ear, loud, car] = [{ type: 'earpiece' }, { type: 'speaker' }, { type: 'bluetooth' }]
  it('switches between the phone and the speaker', () => {
    expect(nextSound([ear, loud], ear)).toBe(loud)
    expect(nextSound([ear, loud], loud)).toBe(ear)
    expect(nextSound([ear, loud], undefined)).toBe(loud)
  })
  it('asks which one when a headset or car is connected too', () => {
    expect(nextSound([ear, loud, car], ear)).toBe('ask')
  })
  it('does nothing on a phone with one way to listen', () => {
    expect(nextSound([loud], loud)).toBeNull()
    expect(nextSound([], undefined)).toBeNull()
  })
})

it('knows whose number was typed, however either one is written', () => {
  const people = [{ id: 'a', phones: ['+14045550188'] }, { id: 'b', phones: ['(770) 555-0100', '404-555-0173'] }, { id: 'c', phones: null }]
  expect(personWith(people, '4045550173')?.id).toBe('b')
  expect(personWith(people, '+14045550173')?.id).toBe('b')
  expect(personWith(people, '404555')).toBeUndefined()
  expect(personWith(people, '')).toBeUndefined()
})

describe('reached', () => {
  const out = outgoingCall({ ref: 'r', locationId: 'shop', to: '+14045550173' })

  it('keeps the typed number until the customer picks up, so a failed or unanswered call can be tried again', () => {
    expect(reached(null, '4045550173')).toBe(false)
    expect(reached(out, '4045550173')).toBe(false)
    expect(reached(callStep(out, { type: 'failed', why: 'No' }), '4045550173')).toBe(false)
    expect(reached(callStep(out, { type: 'ended', at: 5 }), '4045550173')).toBe(false)
    expect(reached(callStep(out, { type: 'connected', at: 5 }), '4045550173')).toBe(true)
  })
  it('leaves another number alone', () => {
    expect(reached(callStep(out, { type: 'connected', at: 5 }), '6785550142')).toBe(false)
  })
})

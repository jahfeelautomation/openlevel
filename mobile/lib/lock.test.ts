import { needsUnlock } from './lock'

const now = 1_000_000

describe('needsUnlock', () => {
  it('never asks when the lock is off', () => {
    expect(needsUnlock({ on: false, leftAt: null, now })).toBe(false)
  })
  it('asks when the app has just been opened', () => {
    expect(needsUnlock({ on: true, leftAt: null, now })).toBe(true)
  })
  it('does not ask again after a quick look at another app', () => {
    expect(needsUnlock({ on: true, leftAt: now - 30_000, now })).toBe(false)
  })
  it('asks after a minute away', () => {
    expect(needsUnlock({ on: true, leftAt: now - 60_000, now })).toBe(true)
  })
  it('asks when the phone clock was turned back', () => {
    expect(needsUnlock({ on: true, leftAt: now + 5_000, now })).toBe(true)
  })
})

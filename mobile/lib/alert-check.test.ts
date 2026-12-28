import { canGetAlerts, checkAlerts, sentText } from './alert-check'

const good = { realPhone: true, online: true, allowed: true, sound: true, mutedKinds: [], registered: true }

describe('checkAlerts', () => {
  it('passes every line on a phone that is set up', () => {
    expect(checkAlerts(good).every((line) => line.ok)).toBe(true)
  })

  it('says how to fix alerts that are turned off, and opens the phone settings', () => {
    const line = checkAlerts({ ...good, allowed: false }).find((l) => !l.ok)
    expect(line).toMatchObject({ fix: 'Turn on notifications for OpenLevel in your phone settings.', settings: true })
  })

  it('names the sound as the problem when alerts are silent', () => {
    expect(checkAlerts({ ...good, sound: false }).filter((l) => !l.ok).map((l) => l.label)).toEqual(['Sound is on'])
  })

  it('names the kinds that are silenced on this phone', () => {
    const line = checkAlerts({ ...good, mutedKinds: ['New leads', 'Voicemails'] }).find((l) => !l.ok)
    expect(line?.fix).toContain('New leads, Voicemails')
  })

  it('does not blame registration when the phone is offline or alerts are off', () => {
    const bad = (state: object) => checkAlerts({ ...good, registered: false, ...state }).filter((l) => !l.ok).map((l) => l.label)
    expect(bad({ online: false })).toEqual(['Connected to OpenLevel'])
    expect(bad({ allowed: false })).toEqual(['Alerts are allowed'])
    expect(bad({})).toEqual(['This phone is signed up for alerts'])
  })
})

describe('sentText', () => {
  it('says plainly what happened to the test alert', () => {
    expect(sentText({ phones: 1, sent: 1, problem: null })).toBe('Sent. It should show up in a few seconds.')
    expect(sentText({ phones: 0, sent: 0, problem: 'not_registered' })).toContain('not signed up')
    expect(sentText({ phones: 1, sent: 0, problem: 'not_set_up' })).toContain('server')
    expect(sentText({ phones: 1, sent: 0, problem: 'DeviceNotRegistered' })).toContain('Sign out')
    expect(sentText({ phones: 1, sent: 0, problem: 'SomethingNew' })).toContain('SomethingNew')
  })
})

describe('which devices can get alerts', () => {
  it.each([
    ['ios', true, true],
    ['ios', false, false],
    ['android', true, true],
    ['android', false, true],
    ['web', true, false],
  ])('%s, real phone %s: %s', (os, realPhone, can) => {
    expect(canGetAlerts(os, realPhone)).toBe(can)
  })
})

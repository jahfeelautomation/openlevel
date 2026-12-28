import { describe, expect, it } from 'vitest'
import { cleanRow } from './contact-import'

describe('cleaning one row of an imported file', () => {
  it('tidies a normal row', () => {
    expect(cleanRow({ name: '  Pat   Rivers ', phone: '(971) 555-0100', email: ' Pat@Example.com ' })).toEqual({
      ok: true,
      row: { name: 'Pat Rivers', phone: '+19715550100', email: 'pat@example.com' },
      leftOut: [],
    })
  })

  it.each([
    ['971.555.0100 x12', '+19715550100'],
    ['971-555-0100 ext. 12', '+19715550100'],
    ['1 971 555 0100', '+19715550100'],
    ['971-555-0100 / 971-555-0199', '+19715550100'],
    ['971-555-0100; 971-555-0199', '+19715550100'],
    ['9715550100.0', '+19715550100'],
    ["'9715550100", '+19715550100'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('reads the phone %s', (phone, saved) => {
    expect(cleanRow({ phone })).toMatchObject({ ok: true, row: { phone: saved }, leftOut: [] })
  })

  it.each(['9.71555E+09', '555-0100', 'call Pat', '07911 123456', '+12', '1234567890123456789'])(
    'does not guess at the phone %s',
    (phone) => {
      expect(cleanRow({ name: 'Pat', phone })).toEqual({ ok: false, reason: 'bad_phone' })
    },
  )

  it('keeps a row with a good email and says the phone was left out', () => {
    expect(cleanRow({ phone: '555-0100', email: 'pat@example.com' })).toEqual({
      ok: true,
      row: { email: 'pat@example.com' },
      leftOut: ['phone'],
    })
  })

  it('keeps a row with a good phone and says the email was left out', () => {
    expect(cleanRow({ phone: '9715550100', email: 'pat at example' })).toMatchObject({ ok: true, leftOut: ['email'] })
  })

  it('takes the first of several emails', () => {
    expect(cleanRow({ email: 'Pat <pat@example.com>, office@example.com' })).toMatchObject({
      row: { email: 'pat@example.com' },
      leftOut: [],
    })
  })

  it('skips a row with no way to reach the person', () => {
    expect(cleanRow({ name: 'Pat Rivers', phone: ' ', email: '' })).toEqual({ ok: false, reason: 'no_phone_or_email' })
    expect(cleanRow({ email: 'nope' })).toEqual({ ok: false, reason: 'bad_email' })
  })
})

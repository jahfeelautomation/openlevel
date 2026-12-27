import { draftFromPhone } from './phone-contact'

describe('draftFromPhone', () => {
  it('takes the name, first number and first email', () => {
    expect(
      draftFromPhone({
        givenName: 'Dana',
        familyName: 'Ruiz',
        phones: [{ number: '(602) 555-0100' }, { number: '602 555 0199' }],
        emails: [{ address: 'dana@example.com' }],
      }),
    ).toEqual({ name: 'Dana Ruiz', phone: '(602) 555-0100', email: 'dana@example.com' })
  })
  it('uses the company when there is no person name', () => {
    expect(draftFromPhone({ company: 'Ruiz Roofing' })).toEqual({ name: 'Ruiz Roofing', phone: '', email: '' })
  })
  it('skips blank numbers and emails', () => {
    expect(
      draftFromPhone({ givenName: 'Al', phones: [{ number: ' ' }, { number: '6025550100' }], emails: [{ address: null }] }),
    ).toEqual({ name: 'Al', phone: '6025550100', email: '' })
  })
})

import { addressLinks, contactEdits, personName, sameText, searchPeople, sendKey } from './people'

describe('personName', () => {
  it('uses the full name, then first and last, then phone, then email', () => {
    expect(personName({ name: 'Dana Reed' })).toBe('Dana Reed')
    expect(personName({ name: ' ', first_name: 'Dana', last_name: null })).toBe('Dana')
    expect(personName({ name: null, phones: ['+16025550100'] })).toBe('(602) 555-0100')
    expect(personName({ emails: ['dana@example.com'] })).toBe('dana@example.com')
  })

  it('says so when nothing is known', () => {
    expect(personName(null)).toBe('No name')
  })
})

describe('addressLinks', () => {
  it('builds dialer, text and email links without spaces or brackets', () => {
    expect(addressLinks({ phones: ['(602) 555-0100'], emails: ['dana@example.com'] })).toEqual({
      call: 'tel:6025550100',
      text: 'sms:6025550100',
      email: 'mailto:dana@example.com',
    })
  })

  it('leaves out what the contact does not have', () => {
    expect(addressLinks({ phones: [], emails: null })).toEqual({ call: null, text: null, email: null })
  })
})

describe('contactEdits', () => {
  const was = { name: 'Dana', phone: '+16025550100', email: null }

  it('sends only what changed, with what the form loaded', () => {
    expect(contactEdits(was, { name: 'Dana Reed', phone: '+16025550100', email: '' })).toEqual({ name: 'Dana Reed', was })
  })

  it('clears a field that was emptied', () => {
    expect(contactEdits(was, { name: 'Dana', phone: ' ', email: '' })).toEqual({ phone: null, was })
  })

  it('is null when nothing changed', () => {
    expect(contactEdits(was, { name: 'Dana ', phone: '+16025550100', email: '' })).toBeNull()
  })
})

describe('searchPeople', () => {
  const people = [
    { id: '1', name: 'Dana Reed', phones: ['+16025550100'], emails: [], tags: ['vip'] },
    { id: '2', name: 'Lee Park', phones: [], emails: ['lee@example.com'], tags: [] },
  ]

  it('finds by name, digits of a phone, email and tag', () => {
    expect(searchPeople(people, 'reed').map((p) => p.id)).toEqual(['1'])
    expect(searchPeople(people, '602-555').map((p) => p.id)).toEqual(['1'])
    expect(searchPeople(people, 'LEE@').map((p) => p.id)).toEqual(['2'])
    expect(searchPeople(people, 'vip').map((p) => p.id)).toEqual(['1'])
  })

  it('gives everyone for an empty search', () => {
    expect(searchPeople(people, '  ')).toHaveLength(2)
  })
})

describe('sendKey', () => {
  it('is long enough for the server and different each time', () => {
    const a = sendKey()
    expect(a.length).toBeGreaterThanOrEqual(8)
    expect(a.length).toBeLessThanOrEqual(100)
    expect(sendKey()).not.toBe(a)
  })
})

describe('sameText', () => {
  it('says why two contacts look like the same person', () => {
    expect(sameText(['phone'])).toBe('Same phone')
    expect(sameText(['email', 'name'])).toBe('Same email and name')
    expect(sameText(['phone', 'email', 'name'])).toBe('Same phone, email and name')
  })
})

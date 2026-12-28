import { contactLine, mergeWarning, suggestKeep } from './merge'

const person = (id: string, more: object = {}) => ({ id, name: null, phones: [], emails: [], tags: [], created_at: '2026-01-02T00:00:00Z', ...more })

describe('merging duplicates on the phone', () => {
  it('tells two look-alikes apart by every phone and email', () => {
    expect(contactLine(person('a', { phones: ['+15035550142'], emails: ['pat@example.com'] }))).toBe('(503) 555-0142 · pat@example.com')
  })

  it('says so when there is no phone or email', () => {
    expect(contactLine(person('a'))).toBe('No phone or email')
  })

  it('suggests keeping the one with more filled in', () => {
    const thin = person('thin', { name: 'Pat', created_at: '2025-01-01T00:00:00Z' })
    const full = person('full', { name: 'Pat', phones: ['+15035550142'], tags: ['vip'] })
    expect(suggestKeep([thin, full])).toBe('full')
    expect(suggestKeep([full, thin])).toBe('full')
  })

  it('suggests the older one when both are equally filled in', () => {
    const older = person('older', { name: 'Pat', created_at: '2025-01-01T00:00:00Z' })
    const newer = person('newer', { name: 'Pat' })
    expect(suggestKeep([newer, older])).toBe('older')
  })

  it('ignores blank custom fields when counting', () => {
    const blanks = person('blanks', { custom_fields: { a: '', b: null } })
    const older = person('older', { created_at: '2025-01-01T00:00:00Z' })
    expect(suggestKeep([blanks, older])).toBe('older')
  })

  it('warns that a merge moves everything and is final', () => {
    expect(mergeWarning(person('a', { name: 'Pat Rivers' }), person('b', { emails: ['pat@example.com'] }))).toBe(
      "Everything from pat@example.com moves to Pat Rivers. This can't be undone.",
    )
  })

  it('names the other one by phone or email when both have the same name', () => {
    expect(mergeWarning(person('a', { name: 'Pat Rivers' }), person('b', { name: 'pat rivers', emails: ['pat@example.com'] }))).toBe(
      "Everything from the other Pat Rivers (pat@example.com) moves to this one. This can't be undone.",
    )
  })
})

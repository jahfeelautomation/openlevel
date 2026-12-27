import { describe, expect, it } from 'vitest'
import type { Contact } from '../../lib/api'
import { contactLine, mergeChoices, suggestKeep } from './merge-contacts'

const person = (id: string, over: Partial<Contact> = {}): Contact =>
  ({
    id,
    name: null,
    phones: [],
    emails: [],
    tags: [],
    custom_fields: {},
    owner_id: null,
    created_at: '2026-12-01T00:00:00.000Z',
    ...over,
  }) as Contact

describe('mergeChoices', () => {
  const sam = person('a', { name: 'Sam Smith', phones: ['+15035550101'] })
  const sammy = person('b', { name: 'Sammy Smith', emails: ['sam@example.com'] })
  const jo = person('c', { name: 'Jo Doe', phones: ['+15035550199'] })

  it('never offers the contact itself', () => {
    expect(mergeChoices([sam, sammy, jo], 'a', '').map((c) => c.id)).toEqual(['b', 'c'])
  })

  it('searches name, email and a phone typed the way people write it', () => {
    expect(mergeChoices([sam, sammy, jo], 'a', 'SAMMY').map((c) => c.id)).toEqual(['b'])
    expect(mergeChoices([sam, sammy, jo], 'a', 'sam@').map((c) => c.id)).toEqual(['b'])
    expect(mergeChoices([sam, sammy, jo], 'a', '(503) 555-0199').map((c) => c.id)).toEqual(['c'])
  })

  it('shows a short list so the page stays quick with thousands of contacts', () => {
    const many = Array.from({ length: 50 }, (_, i) => person(`p${i}`, { name: `Person ${i}` }))
    expect(mergeChoices(many, 'x', '')).toHaveLength(20)
  })
})

describe('suggestKeep', () => {
  it('keeps the contact with more filled in', () => {
    const bare = person('a', { phones: ['+15035550101'], created_at: '2026-01-01T00:00:00.000Z' })
    const full = person('b', { name: 'Sam Smith', phones: ['+15035550101'], emails: ['s@example.com'] })
    expect(suggestKeep([bare, full])).toBe('b')
    expect(suggestKeep([full, bare])).toBe('b')
  })

  it('keeps the older one when they are equally filled in', () => {
    const newer = person('a', { name: 'Sam Smith' })
    const older = person('b', { name: 'Sam Smith', created_at: '2026-01-01T00:00:00.000Z' })
    expect(suggestKeep([newer, older])).toBe('b')
  })
})

describe('contactLine', () => {
  it('lists every phone and email so two look-alikes can be told apart', () => {
    expect(contactLine(person('a', { phones: ['+15035550101'], emails: ['s@example.com', 't@example.com'] }))).toBe(
      '(503) 555-0101 · s@example.com · t@example.com',
    )
  })
  it('says so when there is nothing', () => {
    expect(contactLine(person('a'))).toBe('No phone or email')
  })
})

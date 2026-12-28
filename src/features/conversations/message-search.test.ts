import { describe, expect, it } from 'vitest'
import { foundRow, wordsToFind } from './message-search'

const found = (over = {}) => ({
  conversation_id: 'c1', contact_id: 'p1', contact_name: 'Dana Ruiz', channel: 'sms', message_id: 'm1',
  body: 'The gate code is 4471', direction: 'inbound' as const, created_at: '2026-12-01T12:00:00Z', ...over,
})

describe('wordsToFind', () => {
  it('waits for two letters and drops the spaces around them', () => {
    expect(wordsToFind('  g ')).toBeNull()
    expect(wordsToFind('  gate ')).toBe('gate')
  })
})

describe('foundRow', () => {
  it('says who, what and where it opens', () => {
    expect(foundRow(found(), 'gate')).toEqual({ id: 'm1', path: '/conversations/c1', who: 'Dana Ruiz', what: 'The gate code is 4471' })
  })
  it('marks our own words and names a contact with no name', () => {
    expect(foundRow(found({ direction: 'outbound', contact_name: null }), 'gate')).toMatchObject({ who: 'Unknown contact', what: 'You: The gate code is 4471' })
  })
  it('cuts a long message to the part with the words in it', () => {
    const { what } = foundRow(found({ body: `${'before '.repeat(30)}the gate code ${'after '.repeat(30)}` }), 'GATE')
    expect(what).toMatch(/^….*gate code.*…$/)
  })
})

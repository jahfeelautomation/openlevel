import { around, keepSearch, searchAll } from './search'

const all = {
  contacts: [
    { id: 'p1', name: 'Dana Ruiz', phones: ['+15035550101'], emails: ['dana@example.com'] },
    { id: 'p2', name: 'Bo Lin', phones: ['+15035550102'], emails: [] },
  ],
  chats: [
    { id: 'c1', status: 'open', channel: 'sms', contact: { id: 'p1', name: 'Dana Ruiz' }, last_message: 'See you Tuesday' },
    { id: 'c2', status: 'open', channel: 'sms', contact: { id: 'p2', name: 'Bo Lin' }, last_message: 'How much for the ROOF?' },
  ],
  deals: [
    { id: 'd1', name: 'Roof repair', contact_name: 'Dana Ruiz', status: 'open', value_cents: 125000 },
    { id: 'd2', name: 'Gutters', contact_name: 'Bo Lin', status: 'won', value_cents: 0 },
  ],
}
const found = (text: string) => searchAll(all, text).map((s) => [s.title, s.data.map((r) => r.path)])

describe('searchAll', () => {
  it('looks through people, messages and deals at once', () => {
    expect(found('dana')).toEqual([
      ['Contacts', ['/contact/p1']],
      ['Conversations', ['/conversation/c1']],
      ['Deals', ['/deal/d1']],
    ])
  })
  it('finds words inside the last message and leaves out empty groups', () => {
    expect(found('roof')).toEqual([['Conversations', ['/conversation/c2']], ['Deals', ['/deal/d1']]])
  })
  it('finds a phone number however it is typed', () => {
    expect(found('503-555-0102')[0]).toEqual(['Contacts', ['/contact/p2']])
  })
  it('waits for something to look for', () => expect(found('  ')).toEqual([]))
  it('describes each result', () => {
    const [, , deals] = searchAll(all, 'dana')
    expect(deals.data[0]).toMatchObject({ title: 'Roof repair', detail: 'Dana Ruiz, $1,250' })
  })
})

describe('keepSearch', () => {
  it('keeps the last five, newest first, once each', () => {
    expect(keepSearch(['a', 'b', 'c', 'd', 'e'], 'f')).toEqual(['f', 'a', 'b', 'c', 'd'])
    expect(keepSearch(['a', 'b'], ' B ')).toEqual(['B', 'a'])
    expect(keepSearch(['a'], '  ')).toEqual(['a'])
  })
})

const older = (over = {}) => ({
  conversation_id: 'c1', contact_id: 'p1', contact_name: 'Dana Ruiz', channel: 'sms', message_id: 'm1',
  body: 'The gate code is 4471', direction: 'inbound' as const, created_at: '2026-12-01T12:00:00Z', ...over,
})

describe('older messages found by the server', () => {
  it('come after the rest and open their conversation', () => {
    expect(searchAll(all, 'gate', [older()])).toEqual([
      { title: 'Messages', data: [{ id: 'm1', kind: 'message', title: 'Dana Ruiz', detail: 'The gate code is 4471', path: '/conversation/c1' }] },
    ])
  })
  it('say when the words were ours', () => {
    expect(searchAll(all, 'gate', [older({ direction: 'outbound' })])[0].data[0].detail).toBe('You: The gate code is 4471')
  })
  it('are not repeated when the conversation already shows those words', () => {
    const same = older({ conversation_id: 'c2', body: 'How much for the ROOF?' })
    expect(searchAll(all, 'roof', [same]).map((s) => s.title)).toEqual(['Conversations', 'Deals'])
  })
  it('still show when the conversation was only found by name', () => {
    expect(searchAll(all, 'dana', [older({ body: 'Ask for Dana' })]).map((s) => s.title)).toContain('Messages')
  })
  it('have a name to show when the contact has none', () => {
    expect(searchAll(all, 'gate', [older({ contact_name: null })])[0].data[0].title).toBe('Unknown contact')
  })
})

describe('around', () => {
  it('keeps a short message whole, on one line', () => {
    expect(around('Hi\n  there', 'hi')).toBe('Hi there')
  })
  it('cuts a long message to the part with the words in it', () => {
    const cut = around(`${'before '.repeat(30)}the gate code is 4471 ${'after '.repeat(30)}`, 'GATE code')
    expect(cut).toContain('gate code')
    expect(cut.startsWith('…')).toBe(true)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.length).toBeLessThanOrEqual(92)
  })
})

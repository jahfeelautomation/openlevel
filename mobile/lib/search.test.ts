import { keepSearch, searchAll } from './search'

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

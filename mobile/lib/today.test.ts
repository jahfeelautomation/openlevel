import { todayCards } from './today'

const now = new Date(2026, 11, 27, 12, 0)
const iso = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString()
const none = { waiting: [], drafts: [], tasks: [], visits: [], deals: [], me: 'me' }

describe('todayCards', () => {
  it('says so plainly when nothing needs doing', () => {
    const cards = todayCards(none, now)
    expect(cards.map((c) => [c.id, c.value, c.detail])).toEqual([
      ['waiting', '0', 'Everyone has an answer'],
      ['visits', '0', 'Nothing more today'],
      ['tasks', '0', 'Nothing due'],
      ['deals', '$0', 'No open deals'],
    ])
    expect(cards.every((c) => !c.late)).toBe(true)
  })
  it('counts waiting customers and ready drafts', () => {
    const [card] = todayCards({ ...none, waiting: [{}, {}], drafts: [{}] }, now)
    expect(card).toMatchObject({ value: '2', detail: '1 reply ready to check' })
    expect(todayCards({ ...none, waiting: [{}] }, now)[0].detail).toBe('Waiting on a reply')
  })
  it('counts what is left of today and names the next one', () => {
    const visits = [
      { starts_at: iso(27, 9), status: 'completed', title: 'Early', contact_name: 'Al' },
      { starts_at: iso(27, 16), status: 'scheduled', title: 'Late visit', contact_name: null },
      { starts_at: iso(27, 14), status: 'confirmed', title: 'Estimate', contact_name: 'Dana' },
      { starts_at: iso(27, 15), status: 'cancelled', title: 'Off', contact_name: 'Bo' },
      { starts_at: iso(28, 9), status: 'scheduled', title: 'Tomorrow', contact_name: 'Cy' },
    ]
    const card = todayCards({ ...none, visits }, now)[1]
    expect(card.value).toBe('2')
    expect(card.detail).toMatch(/^Next: Dana, 2:00/)
  })
  it('counts tasks late and due today, not later ones, done ones or a teammate’s', () => {
    const tasks = [
      { due_at: iso(26, 9), completed_at: null, assignee: 'me' },
      { due_at: iso(27, 17), completed_at: null, assignee: null },
      { due_at: iso(28, 9), completed_at: null, assignee: 'me' },
      { due_at: iso(26, 9), completed_at: iso(26, 10), assignee: 'me' },
      { due_at: iso(26, 9), completed_at: null, assignee: 'zoe' },
      { due_at: null, completed_at: null, assignee: 'me' },
    ]
    expect(todayCards({ ...none, tasks }, now)[2]).toMatchObject({ value: '2', detail: '1 late', late: true })
  })
  it('adds up open deals only', () => {
    const deals = [
      { status: 'open', value_cents: 120000 },
      { status: 'open', value_cents: '30000' },
      { status: 'won', value_cents: 500000 },
      { status: 'open', value_cents: null },
    ]
    expect(todayCards({ ...none, deals }, now)[3]).toMatchObject({ value: '$1,500', detail: '3 open deals' })
  })
})

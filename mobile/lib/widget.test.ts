import type { TodayCard } from './today'
import { widgetTimeline } from './widget'

const cards: TodayCard[] = [
  { id: 'waiting', title: 'Waiting on you', value: '2', detail: 'Waiting on a reply', late: false },
  { id: 'visits', title: 'Still to come today', value: '1', detail: 'Next: Sam Smith, 2:00 PM', late: false },
  { id: 'tasks', title: 'Tasks due', value: '3', detail: '1 late', late: true },
  { id: 'deals', title: 'Open deals', value: '$4,500', detail: '2 open deals', late: false },
]
const now = new Date(2026, 11, 27, 13, 0)

describe('the home screen widget', () => {
  it('shows the business and the same numbers as the Today screen', () => {
    const [first] = widgetTimeline({ business: 'Alex Cash Offers', cards, locked: false, now })
    expect(first!.date).toEqual(now)
    expect(first!.props.business).toBe('Alex Cash Offers')
    expect(first!.props.rows.map((r) => [r.title, r.value])).toEqual([
      ['Waiting on you', '2'],
      ['Still to come today', '1'],
      ['Tasks due', '3'],
      ['Open deals', '$4,500'],
    ])
    expect(first!.props.rows[1]!.detail).toBe('Next: Sam Smith, 2:00 PM')
  })

  it('keeps names and money off the home screen when app lock is on', () => {
    const shown = JSON.stringify(widgetTimeline({ business: 'Alex Cash Offers', cards, locked: true, now }))
    expect(shown).not.toContain('Sam Smith')
    expect(shown).not.toContain('$')
    expect(shown).toContain('Waiting on you')
  })

  it('stops showing today once the day is over', () => {
    const timeline = widgetTimeline({ business: 'Alex Cash Offers', cards, locked: false, now })
    expect(timeline).toHaveLength(2)
    expect(timeline[1]!.date).toEqual(new Date(2026, 11, 28))
    expect(timeline[1]!.props.rows).toEqual([])
    expect(timeline[1]!.props.note).toBe('Open the app to see today')
  })

  it('shows nothing about the business once signed out', () => {
    expect(widgetTimeline(null)).toEqual([
      { date: expect.any(Date), props: { business: 'OpenLevel', rows: [], note: 'Sign in to see today' } },
    ])
  })
})

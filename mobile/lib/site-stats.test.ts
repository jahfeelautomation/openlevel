import { dayBars, shares } from './site-stats'

describe('dayBars', () => {
  const now = new Date('2026-12-27T12:00:00Z')
  it('shows thirty days ending today, with quiet days as zero', () => {
    const bars = dayBars([{ day: '2026-12-25', visitors: 4, views: 9 }], now)
    expect(bars).toHaveLength(30)
    expect(bars[0]).toMatchObject({ day: '2026-11-28', visitors: 0, height: 0 })
    expect(bars[27]).toMatchObject({ day: '2026-12-25', visitors: 4, height: 1 })
    expect(bars[29]?.day).toBe('2026-12-27')
  })
  it('sizes each day against the busiest one', () => {
    const bars = dayBars(
      [
        { day: '2026-12-26', visitors: 10, views: 10 },
        { day: '2026-12-27', visitors: 5, views: 5 },
      ],
      now,
    )
    expect(bars[28]?.height).toBe(1)
    expect(bars[29]?.height).toBe(0.5)
  })
  it('stays flat when nobody came', () => {
    expect(dayBars([], now).every((bar) => bar.height === 0)).toBe(true)
  })
})

describe('shares', () => {
  it('sizes each row against the biggest one', () => {
    expect(shares([{ label: 'Google', count: 8 }, { label: 'Direct', count: 2 }])).toEqual([
      { label: 'Google', count: 8, share: 1 },
      { label: 'Direct', count: 2, share: 0.25 },
    ])
  })
  it('copes with counts that come back as text', () => {
    expect(shares([{ label: 'Google', count: '4' as never }])).toEqual([{ label: 'Google', count: 4, share: 1 }])
  })
})

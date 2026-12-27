import { ago, clockLabel, dayLabel, dueLabel, leadLabel, money } from './format'

const now = new Date(2026, 11, 27, 14, 0)
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()

describe('format', () => {
  it('says how long ago something happened', () => {
    expect(ago(at(27, 13, 59), now)).toBe('1m')
    expect(ago(new Date(+now - 20_000).toISOString(), now)).toBe('now')
    expect(ago(at(27, 11), now)).toBe('3h')
    expect(ago(at(25, 13), now)).toBe('2d')
    expect(ago(at(1, 13), now)).toBe('Dec 1')
  })

  it('never says a clock running a little ahead is in the past', () => {
    expect(ago(at(27, 14, 1), now)).toBe('now')
  })

  it('names a day the way a person would', () => {
    expect(dayLabel(at(27, 9), now)).toBe('Today')
    expect(dayLabel(at(28, 0, 30), now)).toBe('Tomorrow')
    expect(dayLabel(at(26, 23, 30), now)).toBe('Yesterday')
    expect(dayLabel(at(30, 9), now)).toBe('Wed, Dec 30')
  })

  it('marks a task late only once its time has passed', () => {
    expect(dueLabel(at(27, 13), now)).toEqual({ text: 'Due today, 1:00 PM', late: true })
    expect(dueLabel(at(27, 16), now)).toEqual({ text: 'Due today, 4:00 PM', late: false })
    expect(dueLabel(null, now)).toBeNull()
  })

  it('writes money, clock times and lead times in plain words', () => {
    expect(money(125000)).toBe('$1,250')
    expect(money(125050)).toBe('$1,250.50')
    expect(money(null)).toBe('$0')
    expect(clockLabel('08:00')).toBe('8:00 AM')
    expect(clockLabel('00:30')).toBe('12:30 AM')
    expect(clockLabel('21:00')).toBe('9:00 PM')
    expect(leadLabel(30)).toBe('30 minutes')
    expect(leadLabel(60)).toBe('1 hour')
    expect(leadLabel(1440)).toBe('1 day')
  })
})

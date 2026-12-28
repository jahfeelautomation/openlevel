import { addDays, formatHm, zonedWallToUtc, zonedYmd, parseYmd } from './availability'

// The dates of a repeating visit. Rules: workflows/appointments/CONTEXT.md.

export const REPEAT_EVERY = ['week', 'two_weeks', 'month'] as const
export type RepeatEvery = (typeof REPEAT_EVERY)[number]
export const MOST_VISITS = 52

export interface VisitTime {
  startsAt: string
  endsAt: string
}

/** The date `n` months later. A month without that day uses its last day. */
function addMonths(ymd: string, n: number): string {
  const { year, month, day } = parseYmd(ymd)
  const last = new Date(Date.UTC(year, month + n, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 + n, Math.min(day, last))).toISOString().slice(0, 10)
}

/** Every visit of a repeat, the first one included. The clock time on the
 *  calendar's own wall stays the same when the clocks change. */
export function repeatTimes(first: VisitTime, every: RepeatEvery, times: number, timeZone: string): VisitTime[] {
  const start = new Date(first.startsAt)
  const length = +new Date(first.endsAt) - +start
  const day = zonedYmd(start, timeZone)
  const { hour, minute } = formatHm(start, timeZone)
  return Array.from({ length: times }, (_, n) => {
    if (n === 0) return first
    const on = every === 'month' ? addMonths(day, n) : addDays(day, n * (every === 'week' ? 7 : 14))
    const at = zonedWallToUtc({ ...parseYmd(on), hour, minute }, timeZone)
    return { startsAt: at.toISOString(), endsAt: new Date(+at + length).toISOString() }
  })
}

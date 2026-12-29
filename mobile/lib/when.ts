/** Choosing a day and a time without a native picker. Everything is in the phone's own time zone. */
export interface Choice {
  id: string
  label: string
}

const two = (n: number) => String(n).padStart(2, '0')

export const dayId = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
export const timeId = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`

export function at(day: string, time: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  return new Date(y!, m! - 1, d!, h!, min!)
}

/** The next `count` days, plus the day already chosen when it is not one of them. */
export function dayChoices(now: Date, count: number, chosen?: Date | null): Choice[] {
  const ids = Array.from({ length: count }, (_, n) => dayId(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)))
  if (chosen && !ids.includes(dayId(chosen))) ids.push(dayId(chosen))
  const today = dayId(now)
  const tomorrow = dayId(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
  return ids.sort().map((id) => ({
    id,
    label:
      id === today
        ? 'Today'
        : id === tomorrow
          ? 'Tomorrow'
          : at(id, '12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
  }))
}

/** Every time of day, `step` minutes apart, plus the time already chosen when it falls between two. */
export function timeChoices(step: number, chosen?: Date | null): Choice[] {
  const ids: string[] = []
  for (let m = 0; m < 24 * 60; m += step) ids.push(`${two(Math.floor(m / 60))}:${two(m % 60)}`)
  if (chosen && !ids.includes(timeId(chosen))) ids.push(timeId(chosen))
  return ids.sort().map((id) => {
    const [h, m] = id.split(':').map(Number)
    return { id, label: `${h! % 12 || 12}:${two(m!)} ${h! < 12 ? 'AM' : 'PM'}` }
  })
}

export function nextSlot(now: Date, step: number): Date {
  const minutes = now.getHours() * 60 + now.getMinutes()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, (Math.floor(minutes / step) + 1) * step)
}

/** The days of a month such as 2026-06 in weeks from Sunday, with '' before the first and after the last. */
export function monthDays(month: string): string[] {
  const [y, m] = month.split('-').map(Number)
  const before = new Date(y!, m! - 1, 1).getDay()
  const count = new Date(y!, m!, 0).getDate()
  const cells = Math.ceil((before + count) / 7) * 7
  return Array.from({ length: cells }, (_, n) => (n < before || n >= before + count ? '' : `${month}-${two(n - before + 1)}`))
}

export const nextMonth = (month: string, by: 1 | -1): string => {
  const [y, m] = month.split('-').map(Number)
  return dayId(new Date(y!, m! - 1 + by, 1)).slice(0, 7)
}

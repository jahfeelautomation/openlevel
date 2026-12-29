const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())
const daysFrom = (date: Date, now: Date) => Math.round((+day(date) - +day(now)) / 86_400_000)

export const timeLabel = (iso: string) =>
  // Some phones put a narrow space before AM and PM.
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')

export function ago(iso: string, now = new Date()): string {
  const minutes = Math.floor((+now - +new Date(iso)) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  if (minutes < 7 * 1440) return `${Math.floor(minutes / 1440)}d`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** How long ago, in the website's words, for use inside a sentence (src/lib/utils.ts). */
export function sinceText(at: string, now = new Date()): string {
  const mins = Math.max(0, Math.round((+now - Date.parse(at)) / 60_000))
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} minutes ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const near = { '0': 'Today', '1': 'Tomorrow', '-1': 'Yesterday' }[String(daysFrom(date, now))]
  return near ?? date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

export function dueLabel(iso: string | null | undefined, now = new Date()): { text: string; late: boolean } | null {
  if (!iso) return null
  const label = dayLabel(iso, now)
  const name = /^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label
  return { text: `Due ${name}, ${timeLabel(iso)}`, late: new Date(iso) < now }
}

export function money(cents: number | string | null | undefined): string {
  const value = Number(cents ?? 0) / 100
  const digits = Number.isInteger(value) ? 0 : 2
  return value.toLocaleString('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits,
  })
}

/** 21:00 as 9:00 PM. */
export function clockLabel(clock: string): string {
  const [hour = 0, minute = 0] = clock.split(':').map(Number)
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}

export function leadLabel(minutes: number): string {
  const [size, unit] = minutes % 1440 === 0 ? [1440, 'day'] : minutes % 60 === 0 ? [60, 'hour'] : [1, 'minute']
  const count = minutes / (size as number)
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

/** "1 like", "2 likes"; give the plural when it is not just an s. */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

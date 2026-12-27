/** Website visitor numbers, shaped for the small chart and lists on the phone. */

export type Counted = { label: string; count: number }
export type Traffic = { visitors: number; views: number }

export type SiteStats = {
  state: 'no_source' | 'no_site' | 'unavailable' | 'ready'
  contactsBySource: Counted[]
  stats: {
    name: string
    domain: string | null
    last24h: Traffic
    last7d: Traffic
    last30d: Traffic
    daily: (Traffic & { day: string })[]
    sources: Counted[]
    topPages: Counted[]
    actions: Counted[]
  } | null
}

const DAY = 24 * 60 * 60 * 1000

/** Thirty days ending today, quiet days included. The server counts days in UTC, so this does too. */
export function dayBars(daily: (Traffic & { day: string })[], now: Date) {
  const byDay = new Map(daily.map((d) => [d.day, Number(d.visitors)]))
  const days = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(now.getTime() - (29 - i) * DAY).toISOString().slice(0, 10)
    return { day, visitors: byDay.get(day) ?? 0 }
  })
  const most = Math.max(...days.map((d) => d.visitors))
  return days.map((d) => ({ ...d, height: most ? d.visitors / most : 0 }))
}

/** Each row sized against the biggest one. */
export function shares(rows: Counted[]) {
  const counted = rows.map((row) => ({ label: row.label, count: Number(row.count) }))
  const most = Math.max(0, ...counted.map((row) => row.count))
  return counted.map((row) => ({ ...row, share: most ? row.count / most : 0 }))
}

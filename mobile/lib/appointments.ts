import { timeLabel } from './format'
import { dayId, type Choice } from './when'

export type AppointmentStatus = 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'

interface Visit {
  status: string
  starts_at: string
  ends_at: string
}

const LABELS: Record<string, string> = {
  scheduled: 'Booked', confirmed: 'Confirmed', completed: 'Done', cancelled: 'Cancelled', no_show: 'No show',
}
export const statusLabel = (status: string) => LABELS[status] ?? status

/** What a person may sensibly do to a booking right now. */
export function nextSteps(visit: Visit, now: Date): AppointmentStatus[] {
  const started = new Date(visit.starts_at) <= now
  switch (visit.status) {
    case 'cancelled': return started ? [] : ['scheduled']
    case 'completed': return ['no_show']
    case 'no_show': return ['completed']
  }
  if (started) return ['completed', 'no_show', 'cancelled']
  return visit.status === 'confirmed' ? ['cancelled'] : ['confirmed', 'cancelled']
}

/** Bookings grouped by day. A cancelled one is never "coming". */
export function agenda<T extends Visit>(visits: T[], now: Date, show: 'coming' | 'past'): { day: string; data: T[] }[] {
  const start = (visit: T) => new Date(visit.starts_at).getTime()
  const coming = (visit: T) => visit.status !== 'cancelled' && new Date(visit.ends_at) > now
  const wanted = visits
    .filter((visit) => coming(visit) === (show === 'coming'))
    .sort((a, b) => (show === 'coming' ? start(a) - start(b) : start(b) - start(a)))

  const days: { day: string; data: T[] }[] = []
  for (const visit of wanted) {
    const day = dayId(new Date(visit.starts_at))
    const last = days[days.length - 1]
    if (last?.day === day) last.data.push(visit)
    else days.push({ day, data: [visit] })
  }
  return days
}

function lengthLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (rest === 30) return `${hours}.5 hours`
  const text = `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return rest ? `${text} ${rest} min` : text
}

/** How long a booking can be. The calendar's own length is always a choice. */
export function lengthChoices(own: number): Choice[] {
  return [...new Set([15, 30, 45, 60, 90, 120, 180, 240, own])]
    .sort((a, b) => a - b)
    .map((minutes) => ({ id: String(minutes), label: lengthLabel(minutes) }))
}

interface CheckIn extends Visit {
  arrived_at: string | null
  left_at: string | null
  arrived_by_name?: string | null
}

/** The check-in button to show. Arriving is for today's visits; leaving works until it is done. */
export function checkInStep(visit: CheckIn, now: Date): 'arrive' | 'leave' | null {
  if (visit.arrived_at) return visit.left_at ? null : 'leave'
  if (['cancelled', 'no_show', 'completed'].includes(visit.status)) return null
  return dayId(new Date(visit.starts_at)) === dayId(now) ? 'arrive' : null
}

/** "AL arrived at 2:02 PM, left at 2:50 PM (48 min)", or null before anyone arrives. */
export function checkInText(visit: CheckIn): string | null {
  if (!visit.arrived_at) return null
  const arrived = `${visit.arrived_by_name ? `${visit.arrived_by_name} arrived` : 'Arrived'} at ${timeLabel(visit.arrived_at)}`
  if (!visit.left_at) return arrived
  const minutes = Math.round((+new Date(visit.left_at) - +new Date(visit.arrived_at)) / 60_000)
  return `${arrived}, left at ${timeLabel(visit.left_at)} (${minutes < 1 ? 'under a minute' : lengthLabel(minutes)})`
}

/** Who is doing the visit, for its own page. */
export const visitPerson = (visit: { assignee_name?: string | null }) =>
  visit.assignee_name ? `${visit.assignee_name} is doing this visit` : 'Nobody is picked for this visit'

/** The line under a visit's title in the calendar list. */
export const visitLine = (visit: Visit & { contact_name?: string | null; assignee_name?: string | null }) =>
  [
    `${timeLabel(visit.starts_at)} to ${timeLabel(visit.ends_at)}`,
    visit.contact_name,
    visit.assignee_name && `with ${visit.assignee_name}`,
    visit.status !== 'scheduled' && statusLabel(visit.status),
  ].filter(Boolean).join(' · ')

export const REPEAT_CHOICES: Choice[] = [
  { id: '', label: 'Just once' },
  { id: 'week', label: 'Every week' },
  { id: 'two_weeks', label: 'Every 2 weeks' },
  { id: 'month', label: 'Every month' },
]
export const TIMES_CHOICES: Choice[] = [2, 3, 4, 6, 8, 12, 26, 52].map((n) => ({ id: String(n), label: String(n) }))

/** The part of a booking that makes it repeat. The number counts the first visit. */
export const repeatOf = (every: string, times: string) => (every ? { repeat: { every, times: Number(times) } } : {})

export const bookLabel = (every: string, times: string) => (every ? `Book ${times} visits` : 'Book it')

/** True when this visit is still to come and is one of a repeat. */
export const canCancelRest = (visit: { status: string; series_id?: string | null; arrived_at: string | null }) =>
  !!visit.series_id && !visit.arrived_at && (visit.status === 'scheduled' || visit.status === 'confirmed')

/** Shown until the visit ends, when there is a customer to read up on (workflows/meeting-prep/CONTEXT.md). */
export const canGetReady = (visit: { contact_id: string | null; status: string; ends_at: string }, now: Date) =>
  !!visit.contact_id && (visit.status === 'scheduled' || visit.status === 'confirmed') && new Date(visit.ends_at) > now

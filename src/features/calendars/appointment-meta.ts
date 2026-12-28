import { ApiError, type Appointment } from '../../lib/api'
import { formatTime } from '../../lib/utils'

// What the screen says when an appointment change wasn't saved. The rules are in
// workflows/appointments/CONTEXT.md.
const UNCONFIRMED = {
  status: "We couldn't confirm the status change. Refresh the page to see what's saved.",
  book: "We couldn't confirm the booking. Check the calendar before you try again.",
  move: "We couldn't confirm the new time. Check the calendar before you try again.",
}

export type AppointmentAction = keyof typeof UNCONFIRMED

/** True when the server may or may not have saved the change. The screen never retries it. */
export const unconfirmed = (e: unknown) => !(e instanceof ApiError) || e.status >= 500

/** One sentence for the person, never a raw error. */
export function whyNotSaved(action: AppointmentAction, e: unknown): string {
  if (unconfirmed(e)) return UNCONFIRMED[action]
  const err = e as ApiError
  if (err.status === 404) return 'This appointment was not found. Nothing was changed.'
  return /[.!?]$/.test(err.message) ? err.message : "The server couldn't accept this. Nothing was changed."
}

export const byStart = (list: Appointment[]) =>
  [...list].sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())

/** Who checked in at the visit and when, with a map link if a place was saved. Null before anyone arrives. */
export function checkInLine(appt: Appointment): { text: string; map: string | null } | null {
  if (!appt.arrived_at) return null
  const who = appt.arrived_by_name ? `${appt.arrived_by_name} arrived` : 'Arrived'
  const left = appt.left_at ? `, left at ${formatTime(appt.left_at)}` : ''
  const place = appt.arrived_lat !== null && appt.arrived_lng !== null ? `${appt.arrived_lat},${appt.arrived_lng}` : null
  return {
    text: `${who} at ${formatTime(appt.arrived_at)}${left}`,
    map: place && `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`,
  }
}

/** A stored time as the local date and clock the time inputs use. */
export function localParts(iso: string): { date: string; time: string } {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  }
}

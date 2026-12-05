import { ApiError, type Appointment } from '../../lib/api'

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

/** A stored time as the local date and clock the time inputs use. */
export function localParts(iso: string): { date: string; time: string } {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  }
}

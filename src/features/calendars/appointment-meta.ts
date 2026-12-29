import { ApiError, type Appointment } from '../../lib/api'
import { formatTime } from '../../lib/utils'

// What the screen says when an appointment change wasn't saved. The rules are in
// workflows/appointments/CONTEXT.md.
const UNCONFIRMED = {
  status: "We couldn't confirm the status change. Refresh the page to see what's saved.",
  book: "We couldn't confirm the booking. Check the calendar before you try again.",
  move: "We couldn't confirm the new time. Check the calendar before you try again.",
  person: "We couldn't confirm who is doing this visit. Refresh the page to see what's saved.",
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

/** How many are still on. Cancelled ones stay on the list but don't count. */
export const liveCount = (list: Pick<Appointment, 'status'>[]) => list.filter((a) => a.status !== 'cancelled').length

/** Who can do a visit: nobody, then the team, then whoever has it now if they have left the team. */
export function staffChoices(
  team: { id: string; name: string | null }[],
  visit?: { assignee: string | null; assignee_name?: string | null },
): { id: string; label: string }[] {
  const choices = [{ id: '', label: 'Nobody picked' }, ...team.map((p) => ({ id: p.id, label: p.name ?? 'No name' }))]
  const now = visit?.assignee
  if (now && !team.some((p) => p.id === now)) choices.push({ id: now, label: `${visit.assignee_name ?? 'Someone'} (not on this team now)` })
  return choices
}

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

/** The list with one visit as the server saved it. The answer leaves out
 *  people's names, so keep the ones already known while they still fit. */
export function withSaved(list: Appointment[], saved: Appointment): Appointment[] {
  return list.map((a) => {
    if (a.id !== saved.id) return a
    const { assignee_name, ...known } = a
    return a.assignee === saved.assignee ? { ...known, assignee_name, ...saved } : { ...known, ...saved }
  })
}

/** Shown until the visit ends, when there is a customer to read up on (workflows/meeting-prep/CONTEXT.md). */
export const canGetReady = (visit: { contact_id: string | null; status: string; ends_at: string }, now: Date) =>
  !!visit.contact_id && (visit.status === 'scheduled' || visit.status === 'confirmed') && new Date(visit.ends_at) > now

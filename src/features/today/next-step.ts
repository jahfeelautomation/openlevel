import type { Appointment, ContactTaskWithContact } from '../../lib/api'
import { taskDueStatus } from '../tasks/tasks-meta'
import type { Whose } from './whose'

/**
 * Picks what Today shows. Code only, no AI: open tasks that are mine or have no
 * owner, most urgent first. Contract: design/CONTEXT.md.
 */
const rank = { overdue: 0, today: 1, upcoming: 2, none: 3, done: 9 } as const

function mineOrOpen(tasks: ContactTaskWithContact[], me: string | null, now: Date, whose: Whose = 'me') {
  return tasks
    .filter((t) => taskDueStatus(t, now) !== 'done' && (whose === 'team' || !t.assignee || t.assignee === me))
    .sort((a, b) => {
      const r = rank[taskDueStatus(a, now)] - rank[taskDueStatus(b, now)]
      if (r !== 0) return r
      return (a.due_at ?? '').localeCompare(b.due_at ?? '') || a.created_at.localeCompare(b.created_at)
    })
}

/** The one task to do next, or null when nothing is open. */
export function nextStep(tasks: ContactTaskWithContact[], me: string | null, now: Date) {
  return mineOrOpen(tasks, me, now)[0] ?? null
}

/** Open tasks that are overdue or due today, oldest first. With "team", other people's too. */
export function dueToday(tasks: ContactTaskWithContact[], me: string | null, now: Date, whose: Whose = 'me') {
  return mineOrOpen(tasks, me, now, whose).filter((t) => {
    const s = taskDueStatus(t, now)
    return s === 'overdue' || s === 'today'
  })
}

const WEEK_MS = 7 * 86_400_000

/** Bookings still to happen, soonest first. Cancelled and no-show ones are left off. */
function stillToHappen(appointments: Appointment[], now: Date) {
  const from = now.getTime()
  return appointments
    .filter((a) => a.status !== 'cancelled' && a.status !== 'no_show' && Date.parse(a.starts_at) >= from)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
}

/** Bookings still to happen in the next 7 days, soonest first. Cancelled and no-show ones are left off. */
export function comingUp(appointments: Appointment[], now: Date) {
  return stillToHappen(appointments, now).filter((a) => Date.parse(a.starts_at) < now.getTime() + WEEK_MS)
}

/** The Calendar's next step: the soonest booking still to happen, on any day, or null. */
export function nextBooking(appointments: Appointment[], now: Date) {
  return stillToHappen(appointments, now)[0] ?? null
}

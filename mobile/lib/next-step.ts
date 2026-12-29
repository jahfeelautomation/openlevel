/**
 * What Today shows, picked the same way as the website: src/features/today/next-step.ts,
 * tasks-meta.ts and review/call-follow-up.ts. lib/same-as-web.test.ts keeps them the same.
 */
import type { Whose } from './whose'

export interface Task {
  id: string
  title: string
  body?: string | null
  due_at: string | null
  completed_at: string | null
  created_at: string
  assignee: string | null
  contact_id: string
  contact_name: string | null
}

export interface Visit {
  id: string
  title: string
  starts_at: string
  status: string
  contact_id?: string | null
  contact_name?: string | null
  in_charge?: string | null
}

const DAY = 86_400_000
const utcDay = (ms: number) => Math.floor(ms / DAY)

export function taskDue(task: Pick<Task, 'due_at' | 'completed_at'>, now: Date): 'done' | 'overdue' | 'today' | 'upcoming' | 'none' {
  if (task.completed_at != null) return 'done'
  const due = task.due_at == null ? NaN : Date.parse(task.due_at)
  if (!Number.isFinite(due)) return 'none'
  const apart = utcDay(due) - utcDay(now.getTime())
  return apart < 0 ? 'overdue' : apart === 0 ? 'today' : 'upcoming'
}

export function dueLine(task: Pick<Task, 'due_at' | 'completed_at'>, now: Date): string {
  if (!task.due_at) return 'No due date'
  const day = new Date(task.due_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return `${taskDue(task, now) === 'overdue' ? 'Overdue since' : 'Due'} ${day}`
}

const rank = { overdue: 0, today: 1, upcoming: 2, none: 3, done: 9 } as const

/** Open tasks that are mine or have no owner, most urgent first. */
function mineOrOpen(tasks: Task[], me: string | null, now: Date, whose: Whose = 'me') {
  return tasks
    .filter((t) => taskDue(t, now) !== 'done' && (whose === 'team' || !t.assignee || t.assignee === me))
    .sort(
      (a, b) =>
        rank[taskDue(a, now)] - rank[taskDue(b, now)] ||
        (a.due_at ?? '').localeCompare(b.due_at ?? '') ||
        a.created_at.localeCompare(b.created_at),
    )
}

export const nextStep = (tasks: Task[], me: string | null, now: Date): Task | null => mineOrOpen(tasks, me, now)[0] ?? null

/** One contact's next action: the open task due soonest; with none dated, the oldest open one (contact-workspace.ts). */
export function nextForContact<T extends Pick<Task, 'due_at' | 'completed_at' | 'created_at'>>(tasks: T[]): T | null {
  const open = tasks.filter((t) => !t.completed_at)
  const soonest = open.filter((t) => t.due_at).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!))[0]
  return soonest ?? open.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] ?? null
}

export const dueToday = (tasks: Task[], me: string | null, now: Date, whose: Whose = 'me') =>
  mineOrOpen(tasks, me, now, whose).filter((t) => ['overdue', 'today'].includes(taskDue(t, now)))

/** Bookings still to happen in the next 7 days, soonest first. */
export function comingUp(visits: Visit[], now: Date) {
  const from = now.getTime()
  return visits
    .filter((v) => v.status !== 'cancelled' && v.status !== 'no_show' && Date.parse(v.starts_at) >= from && Date.parse(v.starts_at) < from + 7 * DAY)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
}

const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])

/** What waits on a person, or null for nothing. */
export const waitingLine = (replies: number, calls: number): string | null =>
  [...count(replies, 'AI reply', 'AI replies'), ...count(calls, 'note', 'notes')].join(' and ') || null

const dayLine = (at: string) => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export const callLine = (direction: string, at: string): string => `${direction === 'inbound' ? 'They called' : 'You called'}, ${dayLine(at)}`

/** Where a suggestion came from, and when. */
export const sourceLine = (item: { source: string; direction: string; called_at: string }): string =>
  item.source === 'messages' ? `They wrote, ${dayLine(item.called_at)}` : callLine(item.direction, item.called_at)

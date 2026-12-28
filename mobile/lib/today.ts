import { money, timeLabel } from './format'
import { phoneLabel } from './people'

interface Day {
  waiting: unknown[]
  drafts: unknown[]
  tasks: { due_at?: string | null; completed_at?: string | null; assignee?: string | null }[]
  visits: { starts_at: string; status: string; title: string; contact_name?: string | null }[]
  deals: { status: string; value_cents?: number | string | null }[]
  me?: string
}

export interface TodayCard {
  id: 'waiting' | 'visits' | 'tasks' | 'deals'
  title: string
  value: string
  detail: string
  late: boolean
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The four numbers at the top of the app. A teammate's tasks are theirs; tasks nobody has are everyone's. */
export function todayCards(day: Day, now = new Date()): TodayCard[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

  const left = day.visits
    .filter((v) => ['scheduled', 'confirmed'].includes(v.status) && new Date(v.starts_at) >= now && new Date(v.starts_at) < midnight)
    .sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at))
  const next = left[0]

  const due = day.tasks.filter(
    (t) => !t.completed_at && t.due_at && new Date(t.due_at) < midnight && (!t.assignee || t.assignee === day.me),
  )
  const late = due.filter((t) => new Date(t.due_at!) < now).length

  const open = day.deals.filter((d) => d.status === 'open')

  return [
    {
      id: 'waiting',
      title: 'Waiting on you',
      value: String(day.waiting.length),
      detail: day.drafts.length
        ? `${count(day.drafts.length, 'reply', 'replies')} ready to check`
        : day.waiting.length ? 'Waiting on a reply' : 'Everyone has an answer',
      late: false,
    },
    {
      id: 'visits',
      title: 'Still to come today',
      value: String(left.length),
      detail: next
        ? `Next: ${next.contact_name ? phoneLabel(next.contact_name) : next.title}, ${timeLabel(next.starts_at)}`
        : 'Nothing more today',
      late: false,
    },
    {
      id: 'tasks',
      title: 'Tasks due',
      value: String(due.length),
      detail: late ? `${late} late` : due.length ? 'Due today' : 'Nothing due',
      late: late > 0,
    },
    {
      id: 'deals',
      title: 'Open deals',
      value: money(open.reduce((sum, d) => sum + Number(d.value_cents ?? 0), 0)),
      detail: open.length ? count(open.length, 'open deal', 'open deals') : 'No open deals',
      late: false,
    },
  ]
}

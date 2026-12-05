import { CheckCircle2, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { NextStepCard } from '../../components/ui/next-step-card'
import { PageSpinner } from '../../components/ui/spinner'
import { type ContactTaskWithContact, api } from '../../lib/api'
import { useAuth } from '../../state/auth'
import { useTenant } from '../../state/location'
import { formatDueDate, taskDueStatus } from '../tasks/tasks-meta'
import { dueToday, nextStep } from './next-step'

/**
 * Today: the one task to do next, what is due today or late, and how many AI
 * replies wait on a person. Code picks the order; nothing here sends anything.
 * Contract: design/CONTEXT.md.
 */
export function TodayPage() {
  const loc = useTenant().current?.id
  const me = useAuth().operator?.id ?? null
  const [tasks, setTasks] = useState<ContactTaskWithContact[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [waiting, setWaiting] = useState<number | null>(null)

  useEffect(() => {
    if (!loc) return
    let active = true
    setTasks(null)
    setFailed(false)
    api
      .tasks(loc)
      .then((r) => active && setTasks(r.tasks))
      .catch(() => active && (setFailed(true), setTasks([])))
    api
      .waitingDrafts(loc)
      .then((r) => active && setWaiting(r.drafts.length))
      .catch(() => active && setWaiting(null))
    return () => {
      active = false
    }
  }, [loc])

  if (tasks === null) return <PageSpinner label="Loading today" />
  const now = new Date()
  const next = nextStep(tasks, me, now)
  const list = dueToday(tasks, me, now)
  const when = (t: ContactTaskWithContact) =>
    !t.due_at ? 'No due date' : `${taskDueStatus(t, now) === 'overdue' ? 'Overdue since' : 'Due'} ${formatDueDate(t.due_at)}`

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-5 p-5 sm:p-8">
        <header>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Today</h1>
          <p className="text-xs text-slate-500">Your tasks and anything waiting on you. Tasks owned by someone else stay on Tasks.</p>
        </header>

        <NextStepCard
          testId="today-next-step"
          label={next ? `Next step · ${when(next)}` : 'Next step'}
          title={failed ? 'Could not load the tasks' : next ? next.title : 'Nothing to do right now'}
          detail={
            failed
              ? 'Reload the page to try again.'
              : next
                ? `For ${next.contact_name ?? 'a contact'}. ${next.body?.trim() || ''}`.trim()
                : 'Open tasks you own or nobody owns show up here.'
          }
          action={next ? { text: 'Open contact', to: `/contacts/${next.contact_id}` } : undefined}
        />

        {waiting ? (
          <Link
            to="/review"
            data-testid="today-waiting"
            className="flex items-center justify-between rounded-2xl border border-suggest-line bg-suggest px-5 py-4 text-sm font-medium text-suggest-ink hover:bg-suggest-button"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" /> Waiting on you: {waiting} AI {waiting === 1 ? 'reply' : 'replies'}
            </span>
            <span>Review</span>
          </Link>
        ) : null}

        <section aria-label="Due today or late" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">Due today or late ({list.length})</h2>
          {list.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Nothing due today.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200" data-testid="today-list">
              {list.map((t) => (
                <li key={t.id} className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-slate-400" />
                    <span className="text-ink sm:truncate">{t.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 pl-6 text-xs sm:pl-0">
                    <span className={taskDueStatus(t, now) === 'overdue' ? 'text-rose-600' : 'text-slate-500'}>{when(t)}</span>
                    <Link to={`/contacts/${t.contact_id}`} className="font-medium text-ink underline-offset-2 hover:underline">
                      {t.contact_name ?? 'Contact'}
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link to="/tasks" className="mt-3 inline-block text-xs font-medium text-slate-500 hover:text-ink">
            All tasks
          </Link>
        </section>
      </div>
    </div>
  )
}

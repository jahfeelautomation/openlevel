import { CalendarClock, CheckCircle2, MessageCircle, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { NextStepCard } from '../../components/ui/next-step-card'
import { PageSpinner } from '../../components/ui/spinner'
import { type Appointment, type ContactTaskWithContact, type Unanswered, api } from '../../lib/api'
import { useAuth } from '../../state/auth'
import { useTenant } from '../../state/location'
import { formatDueDate, taskDueStatus } from '../tasks/tasks-meta'
import { comingUp, dueToday, nextStep } from './next-step'

/**
 * Today: the one task to do next, what is due today or late, conversations
 * waiting for a reply, bookings coming up, and how many AI replies wait on a
 * person. Code picks the order; nothing here sends anything.
 * Contract: workflows/design/CONTEXT.md.
 */
export function TodayPage() {
  const loc = useTenant().current?.id
  const me = useAuth().operator?.id ?? null
  const [tasks, setTasks] = useState<ContactTaskWithContact[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [waiting, setWaiting] = useState<number | null>(null)
  // null while loading; false when it could not load.
  const [unanswered, setUnanswered] = useState<Unanswered[] | null | false>(null)
  const [bookings, setBookings] = useState<Appointment[] | null | false>(null)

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
    api
      .unanswered(loc)
      .then((r) => active && setUnanswered(r.conversations))
      .catch(() => active && setUnanswered(false))
    const from = new Date()
    api
      .appointments(loc, from.toISOString(), new Date(from.getTime() + 7 * 86_400_000).toISOString())
      .then((r) => active && setBookings(r.appointments))
      .catch(() => active && setBookings(false))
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

        <section aria-label="Waiting for a reply" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">
            Waiting for a reply{Array.isArray(unanswered) ? ` (${unanswered.length})` : ''}
          </h2>
          {unanswered === null ? (
            <p className="mt-2 text-sm text-slate-500">Loading…</p>
          ) : unanswered === false ? (
            <p className="mt-2 text-sm text-rose-600">Could not load the conversations. Reload the page to try again.</p>
          ) : unanswered.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Every customer has had a reply.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200" data-testid="today-unanswered">
              {unanswered.map((c) => (
                <li key={c.id} className="py-2.5 text-sm">
                  <Link to={`/conversations/${c.id}`} className="flex items-start gap-2 hover:underline">
                    <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                    <span className="min-w-0">
                      <span className="font-medium text-ink">{c.contact_name ?? 'Someone'}</span>
                      <span className="text-slate-500"> wrote {sinceText(c.last_message_at, now)}, no reply sent</span>
                      {c.last_message ? <span className="block truncate text-slate-600">“{c.last_message}”</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Coming up" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">Coming up this week</h2>
          {bookings === null ? (
            <p className="mt-2 text-sm text-slate-500">Loading…</p>
          ) : bookings === false ? (
            <p className="mt-2 text-sm text-rose-600">Could not load the bookings. Reload the page to try again.</p>
          ) : comingUp(bookings, now).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No bookings in the next 7 days.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200" data-testid="today-bookings">
              {comingUp(bookings, now).map((a) => (
                <li key={a.id} className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <CalendarClock className="h-4 w-4 shrink-0 text-slate-400" />
                    <span className="text-ink sm:truncate">{a.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 pl-6 text-xs sm:pl-0">
                    <span className="text-slate-500">{bookingText(a.starts_at)}</span>
                    {a.contact_id ? (
                      <Link to={`/contacts/${a.contact_id}`} className="font-medium text-ink underline-offset-2 hover:underline">
                        {a.contact_name || 'Contact'}
                      </Link>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link to="/calendars" className="mt-3 inline-block text-xs font-medium text-slate-500 hover:text-ink">
            Calendar
          </Link>
        </section>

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

function sinceText(at: string, now: Date) {
  const mins = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000))
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} minutes ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

function bookingText(at: string) {
  return new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

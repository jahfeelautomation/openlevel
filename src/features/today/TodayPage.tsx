import { CalendarClock, CheckCircle2, CircleDollarSign, MessageCircle, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatMoney, sinceText } from '../../lib/utils'
import { NextStepCard } from '../../components/ui/next-step-card'
import { PageSpinner } from '../../components/ui/spinner'
import { type Appointment, type CallFollowUp, type ContactTaskWithContact, type QuietDeal, type Unanswered, type WaitingDraft, api } from '../../lib/api'
import { useAuth } from '../../state/auth'
import { useTenant } from '../../state/location'
import { formatDueDate, taskDueStatus } from '../tasks/tasks-meta'
import { quietText } from '../opportunities/quiet'
import { waitingLine } from '../review/call-follow-up'
import { MoreWithTeam, Who, WhoseChoice, useWhose } from './WhoseChoice'
import { comingUp, dueToday, nextStep } from './next-step'
import { WORDS } from './whose'

/**
 * Today: the one task to do next, what is due today or late, conversations
 * waiting for a reply, bookings coming up, deals going quiet, and how many AI
 * replies wait on a person. Code picks the order; nothing here sends anything.
 * Contract: workflows/design/CONTEXT.md.
 */
export function TodayPage() {
  const loc = useTenant().current?.id
  const me = useAuth().operator?.id ?? null
  const [tasks, setTasks] = useState<ContactTaskWithContact[] | null>(null)
  const [failed, setFailed] = useState(false)
  const choice = useWhose(loc)
  const [waiting, setWaiting] = useState<{ drafts: WaitingDraft[]; notes: CallFollowUp[] } | null>(null)
  // null while loading; false when it could not load.
  const [unanswered, setUnanswered] = useState<Unanswered[] | null | false>(null)
  const [bookings, setBookings] = useState<Appointment[] | null | false>(null)
  const [quiet, setQuiet] = useState<{ deals: QuietDeal[]; days: number } | null | false>(null)
  const [allQuiet, setAllQuiet] = useState(false)

  useEffect(() => {
    if (!loc) return
    let active = true
    setTasks(null)
    setFailed(false)
    api
      .tasks(loc)
      .then((r) => active && setTasks(r.tasks))
      .catch(() => active && (setFailed(true), setTasks([])))
    Promise.all([api.waitingDrafts(loc), api.waitingFollowUps(loc)])
      .then(([r, f]) => active && setWaiting({ drafts: r.drafts, notes: f.followUps }))
      .catch(() => active && setWaiting(null))
    api
      .unanswered(loc)
      .then((r) => active && setUnanswered(r.conversations))
      .catch(() => active && setUnanswered(false))
    setQuiet(null)
    setAllQuiet(false)
    api
      .quietDeals(loc)
      .then((r) => active && setQuiet(r))
      .catch(() => active && setQuiet(false))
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
  const list = dueToday(tasks, me, now, choice.whose)
  const allDue = dueToday(tasks, me, now, 'team').map((t) => ({ in_charge: t.assignee }))
  const waits = waiting && waitingLine(choice.mine(waiting.drafts).length, choice.mine(waiting.notes).length)
  const chats = unanswered && choice.mine(unanswered)
  const week = bookings && comingUp(bookings, now)
  const visits = week && choice.mine(week)
  const cold = quiet && choice.mine(quiet.deals)
  const when = (t: ContactTaskWithContact) =>
    !t.due_at ? 'No due date' : `${taskDueStatus(t, now) === 'overdue' ? 'Overdue since' : 'Due'} ${formatDueDate(t.due_at)}`

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-5 p-5 sm:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">Today</h1>
            <p className="text-xs text-slate-500">{WORDS[choice.whose].today}</p>
          </div>
          <WhoseChoice choice={choice} />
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

        {waits ? (
          <Link
            to="/review"
            data-testid="today-waiting"
            className="flex items-center justify-between rounded-2xl border border-suggest-line bg-suggest px-5 py-4 text-sm font-medium text-suggest-ink hover:bg-suggest-button"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" /> {WORDS[choice.whose].waiting}: {waits}
            </span>
            <span>Review</span>
          </Link>
        ) : null}

        <section aria-label="Waiting for a reply" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">
            Waiting for a reply{chats ? ` (${chats.length})` : ''}
          </h2>
          {unanswered === null || chats === null ? (
            <p className="mt-2 text-sm text-slate-500">Loading…</p>
          ) : unanswered === false || chats === false ? (
            <p className="mt-2 text-sm text-rose-600">Could not load the conversations. Reload the page to try again.</p>
          ) : unanswered.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Every customer has had a reply.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200" data-testid="today-unanswered">
              {chats.map((c) => (
                <li key={c.id} className="py-2.5 text-sm">
                  <Link to={`/conversations/${c.id}`} className="flex items-start gap-2 hover:underline">
                    <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                    <span className="min-w-0">
                      <span className="font-medium text-ink">{c.contact_name ?? 'Someone'}</span>
                      <span className="text-slate-500"> wrote {sinceText(c.last_message_at, now)}, no reply sent</span>
                      {c.last_message ? <span className="block truncate text-slate-600">“{c.last_message}”</span> : null}
                    </span>
                    <span className="ml-auto">
                      <Who>{choice.who(c.in_charge)}</Who>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {unanswered ? <MoreWithTeam choice={choice} rows={unanswered} /> : null}
        </section>

        <section aria-label="Coming up" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">Coming up this week</h2>
          {week === null || visits === null ? (
            <p className="mt-2 text-sm text-slate-500">Loading…</p>
          ) : week === false || visits === false ? (
            <p className="mt-2 text-sm text-rose-600">Could not load the bookings. Reload the page to try again.</p>
          ) : week.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No bookings in the next 7 days.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200" data-testid="today-bookings">
              {visits.map((a) => (
                <li key={a.id} className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <CalendarClock className="h-4 w-4 shrink-0 text-slate-400" />
                    <span className="text-ink sm:truncate">{a.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 pl-6 text-xs sm:pl-0">
                    <Who>{choice.who(a.in_charge)}</Who>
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
          {week ? <MoreWithTeam choice={choice} rows={week} /> : null}
          <Link to="/calendars" className="mt-3 inline-block text-xs font-medium text-slate-500 hover:text-ink">
            Calendar
          </Link>
        </section>

        <section aria-label="Due today or late" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">Due today or late ({list.length})</h2>
          {allDue.length === 0 ? (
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
                    <Who>{choice.who(t.assignee)}</Who>
                    <span className={taskDueStatus(t, now) === 'overdue' ? 'text-rose-600' : 'text-slate-500'}>{when(t)}</span>
                    <Link to={`/contacts/${t.contact_id}`} className="font-medium text-ink underline-offset-2 hover:underline">
                      {t.contact_name ?? 'Contact'}
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <MoreWithTeam choice={choice} rows={allDue} />
          <Link to="/tasks" className="mt-3 inline-block text-xs font-medium text-slate-500 hover:text-ink">
            All tasks
          </Link>
        </section>

        <section aria-label="Deals going quiet" className="rounded-2xl bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-ink">Deals going quiet{cold ? ` (${cold.length})` : ''}</h2>
          {quiet === null || cold === null ? (
            <p className="mt-2 text-sm text-slate-500">Loading…</p>
          ) : quiet === false || cold === false ? (
            <p className="mt-2 text-sm text-rose-600">Could not load the deals. Reload the page to try again.</p>
          ) : quiet.deals.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No open deal has gone quiet.</p>
          ) : (
            <>
              <p className="mt-1 text-xs text-slate-500">
                No message, call or visit in {quiet.days} days, and nothing planned. Adding a task with a date takes a deal off this list.
              </p>
              <ul className="mt-3 divide-y divide-slate-200" data-testid="today-quiet">
                {(allQuiet ? cold : cold.slice(0, 5)).map((d) => (
                  <li key={d.id} className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <CircleDollarSign className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="text-ink sm:truncate">
                        {d.name}
                        {Number(d.value_cents) > 0 ? ` · ${formatMoney(d.value_cents)}` : ''}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3 pl-6 text-xs sm:pl-0">
                      <Who>{choice.who(d.in_charge)}</Who>
                      <span className="text-amber-700">{quietText(d.quiet_since, now)}</span>
                      <Link to={`/contacts/${d.contact_id}`} className="font-medium text-ink underline-offset-2 hover:underline">
                        {d.contact_name ?? 'Contact'}
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
              {!allQuiet && cold.length > 5 ? (
                <button type="button" onClick={() => setAllQuiet(true)} className="mr-4 mt-3 text-xs font-medium text-slate-500 hover:text-ink">
                  Show all {cold.length}
                </button>
              ) : null}
            </>
          )}
          {quiet ? <MoreWithTeam choice={choice} rows={quiet.deals} /> : null}
          <Link to="/opportunities" className="mt-3 inline-block text-xs font-medium text-slate-500 hover:text-ink">
            All deals
          </Link>
        </section>
      </div>
    </div>
  )
}

function bookingText(at: string) {
  return new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

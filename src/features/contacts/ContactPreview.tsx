// Design preview of the approved contact workspace (workflows/contact-preview/CONTEXT.md).
// It reads what the app already saved and changes nothing, except Delete, which is the same archive step as the
// contact page. The suggestion card is a fixed example: OpenLevel has no suggestions to review yet.
import {
  ArrowDownLeft,
  ArrowUpRight,
  Circle,
  CreditCard,
  FileText,
  MoreHorizontal,
  Sparkles,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Avatar } from '../../components/ui/avatar'
import { PageSpinner } from '../../components/ui/spinner'
import {
  type Contact,
  type ContactNote,
  type ContactTask,
  type Opportunity,
  type Pipeline,
  type TeamMember,
  type TimelineEvent,
  api,
} from '../../lib/api'
import { formatPhone, relativeTime } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { ConfirmDeleteContactDialog } from './ConfirmDeleteContactDialog'
import {
  type ActivityRow,
  type LinkedDeal,
  activityOf,
  firstNameOf,
  linkedDealOf,
  nextActionOf,
} from './contact-preview'

interface Loaded {
  contact: Contact
  timeline: TimelineEvent[]
  tasks: ContactTask[] | null
  notes: ContactNote[] | null
  team: TeamMember[] | null
  deal: LinkedDeal | null | undefined
}

const ok = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null)

async function loadDeal(loc: string, contactId: string): Promise<LinkedDeal | null> {
  const { pipelines } = await api.pipelines(loc)
  const lists = await Promise.all(pipelines.map((p: Pipeline) => api.opportunities(loc, p.id)))
  const deals: Opportunity[] = lists.flatMap((l) => l.opportunities)
  return linkedDealOf(contactId, deals, pipelines)
}

async function load(loc: string, id: string): Promise<Loaded> {
  const { contact, timeline } = await api.contact(loc, id)
  const [tasks, notes, team, deal] = await Promise.allSettled([
    api.contactTasks(loc, id),
    api.contactNotes(loc, id),
    api.team(loc),
    loadDeal(loc, id),
  ])
  return {
    contact,
    timeline,
    tasks: ok(tasks)?.tasks ?? null,
    notes: ok(notes)?.notes ?? null,
    team: ok(team)?.team ?? null,
    deal: deal.status === 'fulfilled' ? deal.value : undefined,
  }
}

const dueText = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const clock = (iso: string) => new Date(iso).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })
const sourceText = (s: string | null) => {
  if (!s) return 'Not recorded'
  if (s === 'sms') return 'Text message'
  const w = s.replace(/_/g, ' ')
  return w.charAt(0).toUpperCase() + w.slice(1)
}
const statusText: Record<string, string> = { won: 'Won', lost: 'Lost', abandoned: 'Abandoned' }

export function ContactPreview() {
  const { current } = useTenant()
  const loc = current?.id
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [data, setData] = useState<Loaded | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [menu, setMenu] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (!loc || !id) return
    let active = true
    setStatus('loading')
    load(loc, id)
      .then((d) => {
        if (!active) return
        setData(d)
        setStatus('ready')
      })
      .catch(() => active && setStatus('error'))
    return () => {
      active = false
    }
  }, [loc, id])

  if (!loc || !id || status === 'loading') return <PageSpinner label="Loading contact" />
  if (status === 'error' || !data) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-500">Contact not found.</div>
  }

  const { contact, timeline, tasks, notes, team, deal } = data
  const name = contact.name ?? (formatPhone(contact.phones[0]) || 'Unknown')
  const first = firstNameOf(contact)
  const next = tasks ? nextActionOf(tasks) : null
  const rows = activityOf(first, timeline, notes ?? [])
  const owner = !contact.owner_id
    ? 'No owner'
    : !team
      ? 'Could not load the team'
      : (team.find((m) => m.id === contact.owner_id)?.name ?? 'Someone no longer on this team')
  const stage = deal ? (deal.deal.status === 'open' ? deal.stage : `${deal.stage} (${statusText[deal.deal.status]})`) : null

  async function archive() {
    await api.deleteContact(loc!, id!)
    setConfirming(false)
    navigate('/contacts')
  }

  return (
    <div className="ol-scroll h-full overflow-y-auto bg-stone-50" data-testid="contact-preview">
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-4 sm:px-8 sm:pt-6">
        <div className="flex items-center justify-between gap-3">
          <nav className="flex min-w-0 items-center gap-2 text-sm text-slate-500">
            <Link to={`/contacts/${contact.id}`} className="hover:text-slate-800">
              Contacts
            </Link>
            <span aria-hidden>/</span>
            <span className="truncate text-slate-700">{name}</span>
          </nav>
          <span className="shrink-0 rounded-md bg-emerald-100 px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-950">
            Design preview
          </span>
        </div>

        <header className="mt-5 flex items-center gap-4" data-testid="contact-header">
          <Avatar name={name} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Contact</p>
            <h1 className="truncate text-2xl font-semibold text-slate-900 sm:text-4xl">{name}</h1>
          </div>
          {stage ? (
            <span className="hidden rounded-md bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-950 sm:inline">
              Stage: {stage}
            </span>
          ) : null}
          <MoreMenu
            open={menu}
            setOpen={setMenu}
            fullPage={`/contacts/${contact.id}`}
            onDelete={() => {
              setMenu(false)
              setConfirming(true)
            }}
          />
        </header>
        {stage ? <p className="mt-2 text-sm font-medium text-emerald-950 sm:hidden">Stage: {stage}</p> : null}

        <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <main className="min-w-0 space-y-6">
            <NextAction task={next} tasksLoaded={tasks !== null} fullPage={`/contacts/${contact.id}`} />
            <section aria-labelledby="activity-heading">
              <div className="flex items-baseline justify-between">
                <h2 id="activity-heading" className="text-xl font-semibold text-slate-900 sm:text-2xl">
                  Customer activity
                </h2>
                <span className="text-sm text-slate-500">Newest first</span>
              </div>
              {/* The newest real entry first, then the example card, then the rest. */}
              <div className="mt-3 space-y-3" data-testid="activity">
                {notes === null ? <p className="text-sm text-slate-500">Could not load the notes.</p> : null}
                {rows.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No activity yet.</p>
                ) : (
                  <ol className="space-y-3">
                    {rows.slice(0, 1).map((r) => (
                      <ActivityItem key={r.id} row={r} />
                    ))}
                  </ol>
                )}
                <ExampleSuggestion />
                {rows.length > 1 ? (
                  <ol className="space-y-3">
                    {rows.slice(1).map((r) => (
                      <ActivityItem key={r.id} row={r} />
                    ))}
                  </ol>
                ) : null}
              </div>
            </section>
          </main>

          <aside
            className="h-fit rounded-2xl border border-emerald-100 bg-emerald-50/60 p-5"
            aria-labelledby="details-heading"
            data-testid="details"
          >
            <h2 id="details-heading" className="text-xl font-semibold text-slate-900">
              Contact details
            </h2>
            <dl className="mt-4 space-y-4 text-sm">
              <Detail label="Email" value={contact.emails[0] ?? 'None saved'} />
              <Detail label="Phone" value={contact.phones[0] ? formatPhone(contact.phones[0]) : 'None saved'} />
              <Detail label="Contact owner" value={owner} />
              <Detail label="Lead source" value={sourceText(contact.source)} />
              <Detail
                label="Linked deal"
                value={deal === undefined ? 'Could not load deals' : deal ? `${deal.deal.name} (${deal.pipeline})` : 'No deal'}
              />
              {stage ? <Detail label="Deal stage" value={stage} /> : null}
            </dl>
            <Link
              to={`/contacts/${contact.id}`}
              className="mt-5 inline-block text-sm font-medium text-emerald-900 underline underline-offset-4"
            >
              Edit on the full contact page
            </Link>
          </aside>
        </div>

        <p className="mt-8 text-xs text-slate-500">
          Design preview · Everything but the example card is this contact's saved data
        </p>
      </div>
      {confirming ? (
        <ConfirmDeleteContactDialog name={name} onCancel={() => setConfirming(false)} onConfirm={archive} />
      ) : null}
    </div>
  )
}

function MoreMenu({
  open,
  setOpen,
  fullPage,
  onDelete,
}: {
  open: boolean
  setOpen: (v: boolean) => void
  fullPage: string
  onDelete: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open, setOpen])
  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        aria-label="More actions"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
      >
        <MoreHorizontal className="h-5 w-5" />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-20 mt-2 w-52 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <Link role="menuitem" to={fullPage} className="block px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
            Open full contact page
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={onDelete}
            className="block w-full px-3 py-2 text-left text-sm text-rose-700 hover:bg-rose-50"
          >
            Delete contact…
          </button>
        </div>
      ) : null}
    </div>
  )
}

function NextAction({ task, tasksLoaded, fullPage }: { task: ContactTask | null; tasksLoaded: boolean; fullPage: string }) {
  const overdue = task?.due_at ? new Date(task.due_at).getTime() < Date.now() : false
  const when = !task ? null : task.due_at ? `${overdue ? 'Overdue since' : 'Due'} ${dueText(task.due_at)}` : 'No due date'
  return (
    <section
      aria-label="Next action"
      className="rounded-2xl bg-emerald-950 p-5 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:p-7"
      data-testid="next-action"
    >
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-lime-200">
          Next action{when ? ` · ${when}` : ''}
        </p>
        <h2 className="mt-1 text-2xl font-semibold leading-tight sm:text-4xl">
          {task ? task.title : tasksLoaded ? 'No next action yet' : 'Could not load the tasks'}
        </h2>
        <p className="mt-2 text-sm text-emerald-50 sm:text-base">
          {task
            ? task.body?.trim() || 'No reason written on this task.'
            : 'Add a task on the full contact page and it shows here.'}
        </p>
      </div>
      <Link
        to={fullPage}
        className="mt-4 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-lime-200 px-4 py-2 text-sm font-semibold text-emerald-950 hover:bg-lime-100 sm:mt-0"
      >
        {task ? 'Open on contact page' : 'Add a task'} <ArrowUpRight className="h-4 w-4" />
      </Link>
    </section>
  )
}

/** A fixed example of how a suggested change will be reviewed. Its buttons save nothing and say so. */
function ExampleSuggestion() {
  const [said, setSaid] = useState<string | null>(null)
  const press = (what: string) => setSaid(`${what} is an example here. Nothing was saved or changed.`)
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 sm:p-5" data-testid="example-suggestion">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">Example suggestion · Proposed, not saved</p>
      <h3 className="mt-1 text-lg font-semibold text-slate-900">Set a time for the callback</h3>
      <p className="mt-1 text-sm text-slate-700">Would change the callback's time from no set time to Thursday at 10 AM.</p>
      <p className="mt-2 border-l-2 border-amber-400 pl-3 text-sm text-slate-700">
        Source, an example message: “Thursday at 10 AM works for me.”
      </p>
      <p className="mt-2 text-xs text-slate-600">
        OpenLevel does not suggest changes yet. This shows how one will be reviewed: the exact change, where it came
        from, and who approved it.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {['Approve', 'Edit', 'Dismiss'].map((w, i) => (
          <button
            key={w}
            type="button"
            onClick={() => press(w)}
            className={
              i === 0
                ? 'rounded-lg bg-emerald-950 px-3.5 py-1.5 text-sm font-semibold text-white'
                : 'rounded-lg bg-amber-100 px-3.5 py-1.5 text-sm font-medium text-slate-800'
            }
          >
            {w}
          </button>
        ))}
      </div>
      {said ? (
        <p role="status" className="mt-2 text-sm font-medium text-slate-800">
          {said}
        </p>
      ) : null}
    </div>
  )
}

const icons = {
  inbound: ArrowDownLeft,
  outbound: ArrowUpRight,
  note: FileText,
  payment: CreditCard,
  draft: Sparkles,
  other: Circle,
}

function ActivityItem({ row }: { row: ActivityRow }) {
  const Icon = icons[row.kind]
  const quoted = row.kind === 'inbound' || row.kind === 'outbound'
  return (
    <li className="flex gap-3 rounded-xl border border-slate-200 bg-white p-4">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-semibold text-slate-900">{row.title}</p>
          <time dateTime={row.at} title={relativeTime(row.at)} className="shrink-0 text-xs text-slate-500">
            {clock(row.at)}
          </time>
        </div>
        {row.detail ? (
          <p className="mt-0.5 break-words text-sm text-slate-700">{quoted ? `“${row.detail}”` : row.detail}</p>
        ) : null}
        {row.by ? <p className="mt-0.5 text-xs text-slate-500">Note by {row.by}</p> : null}
      </div>
    </li>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words font-semibold text-slate-900">{value}</dd>
    </div>
  )
}

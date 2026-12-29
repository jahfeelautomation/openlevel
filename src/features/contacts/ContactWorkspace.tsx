// The contact page, in the approved workspace layout (workflows/contact-page/CONTEXT.md): the next action first,
// the customer's activity in the middle, and the contact's fields, deal and secondary controls in a side rail.
// The sections that save (status, owner, tags, custom fields, tasks, notes) are the same ones the old page used.
import {
  ArrowDownLeft,
  ArrowDownRight,
  ArrowUpRight,
  Circle,
  CreditCard,
  FileText,
  MoreHorizontal,
  Sparkles,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Avatar } from '../../components/ui/avatar'
import { PageSpinner } from '../../components/ui/spinner'
import {
  type Contact,
  type ContactNote,
  type ContactTask,
  type OptOut,
  type Referrals,
  type Opportunity,
  type Pipeline,
  type TimelineEvent,
  api,
} from '../../lib/api'
import { formatPhone, relativeTime } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { ConfirmDeleteContactDialog } from './ConfirmDeleteContactDialog'
import { ContactAutomations } from './ContactAutomations'
import { ContactCustomFields } from './ContactCustomFields'
import { ContactOptOuts } from './ContactOptOuts'
import { ContactOwner } from './ContactOwner'
import { ContactRecap } from './ContactRecap'
import { ContactReferrer } from './ContactReferrer'
import { ContactState } from './ContactState'
import { ContactTags } from './ContactTags'
import { EditContactDetails } from './EditContactDetails'
import { MergeContactDialog } from './MergeContactDialog'
import { Notes } from './Notes'
import { Tasks } from './Tasks'
import {
  type ActivityRow,
  type LinkedDeal,
  activityOf,
  firstNameOf,
  linkedDealOf,
  nextActionOf,
  whenText,
} from './contact-workspace'

interface Loaded {
  contact: Contact
  timeline: TimelineEvent[]
  optOuts: OptOut[]
  referrals: Referrals
  tasks: ContactTask[] | null
  notes: ContactNote[] | null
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
  const { contact, timeline, opt_outs, referrals } = await api.contact(loc, id)
  const [tasks, notes, deal] = await Promise.allSettled([
    api.contactTasks(loc, id),
    api.contactNotes(loc, id),
    loadDeal(loc, id),
  ])
  return {
    contact,
    timeline,
    optOuts: opt_outs ?? [],
    referrals: referrals ?? { by: null, sent: [] },
    tasks: ok(tasks)?.tasks ?? null,
    notes: ok(notes)?.notes ?? null,
    deal: deal.status === 'fulfilled' ? deal.value : undefined,
  }
}

const dueText = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const sourceText = (s: string | null) => {
  if (!s) return 'Not recorded'
  if (s === 'sms') return 'Text message'
  const w = s.replace(/_/g, ' ')
  return w.charAt(0).toUpperCase() + w.slice(1)
}
const statusText: Record<string, string> = { won: 'Won', lost: 'Lost', abandoned: 'Abandoned' }

export function ContactWorkspace() {
  const { current } = useTenant()
  const loc = current?.id
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [data, setData] = useState<Loaded | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [menu, setMenu] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [editing, setEditing] = useState(false)
  const [merging, setMerging] = useState(false)
  /** Goes up after a merge, to load the page again with everything that moved over. */
  const [merges, setMerges] = useState(0)
  const { state, hash } = useLocation()
  const already = (state as { already?: boolean } | null)?.already === true

  useEffect(() => {
    if (!loc || !id) return
    let active = true
    setStatus('loading')
    load(loc, id)
      .then((d) => {
        if (!active) return
        // A merged contact's old link opens the contact it was merged into.
        if (d.contact.id !== id) {
          navigate(`/contacts/${d.contact.id}`, { replace: true })
          return
        }
        setData(d)
        setStatus('ready')
      })
      .catch(() => active && setStatus('error'))
    return () => {
      active = false
    }
  }, [loc, id, merges, navigate])

  // A link from another page can name a part of this one (#contact-tasks). It only exists once the contact has loaded.
  useEffect(() => {
    if (status === 'ready' && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [status, hash])

  if (!loc || !id || status === 'loading') return <PageSpinner label="Loading contact" />
  if (status === 'error' || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-slate-500">
        <p>Contact not found.</p>
        <Link to="/contacts" className="font-medium text-slate-700 underline underline-offset-4">
          Back to contacts
        </Link>
      </div>
    )
  }

  const { contact, timeline, tasks, notes, deal } = data
  const name = contact.name ?? (formatPhone(contact.phones[0]) || 'Unknown')
  const first = firstNameOf(contact)
  const next = tasks ? nextActionOf(tasks) : null
  const rows = activityOf(first, timeline, notes ?? [])
  const stage = deal ? (deal.deal.status === 'open' ? deal.stage : `${deal.stage} (${statusText[deal.deal.status]})`) : null

  // Tasks and Notes save on their own and report their fresh list here, so the next action and the activity
  // follow along without a reload.
  const setTasks = (t: ContactTask[]) => setData((d) => (d ? { ...d, tasks: t } : d))
  const setNotes = (n: ContactNote[]) => setData((d) => (d ? { ...d, notes: n } : d))
  /** The next action's button: scroll to the tasks; when there is no task yet, put the cursor in "Add a task". */
  const toTasks = (add: boolean) => {
    const el = document.getElementById('contact-tasks')
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (add) el?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }

  /** After an edit (or finding someone else changed the contact): show it, then fetch the new activity row. */
  function contactChanged(next: Contact) {
    setData((d) => (d ? { ...d, contact: next } : d))
    api
      .contact(loc!, id!)
      .then((r) =>
        setData((d) =>
          d && d.contact.id === r.contact.id
            ? {
                ...d,
                contact: r.contact,
                timeline: r.timeline,
                optOuts: r.opt_outs ?? [],
                referrals: r.referrals ?? d.referrals,
              }
            : d,
        ),
      )
      .catch(() => undefined)
  }

  async function archive() {
    await api.deleteContact(loc!, id!)
    setConfirming(false)
    navigate('/contacts')
  }

  return (
    <div className="ol-scroll h-full overflow-y-auto bg-stone-50" data-testid="contact-page">
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-4 sm:px-8 sm:pt-6">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm text-slate-500">
          <Link to="/contacts" className="font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline">
            Contacts
          </Link>
          <span aria-hidden>/</span>
          <span className="truncate text-slate-700">{name}</span>
        </nav>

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
            onMerge={() => {
              setMenu(false)
              setMerging(true)
            }}
            onDelete={() => {
              setMenu(false)
              setConfirming(true)
            }}
          />
        </header>
        {already ? (
          <p role="status" className="mt-4 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
            {first} was already in your contacts, so no second contact was made.
          </p>
        ) : null}
        {stage ? <p className="mt-2 text-sm font-medium text-emerald-950 sm:hidden">Stage: {stage}</p> : null}

        <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <main className="min-w-0 space-y-8">
            <NextAction task={next} tasksLoaded={tasks !== null} onGo={toTasks} />
            <ContactRecap
              locationId={loc}
              contactId={contact.id}
              onPage={new Set(rows.map((r) => r.about))}
              changed={`${contact.updated_at} ${rows.length} ${JSON.stringify(notes?.map((n) => n.updated_at))} ${JSON.stringify(tasks?.map((t) => t.updated_at))}`}
            />
            <section aria-labelledby="activity-heading">
              <div className="flex items-baseline justify-between">
                <h2 id="activity-heading" className="text-xl font-semibold text-slate-900 sm:text-2xl">
                  Customer activity
                </h2>
                <span className="text-sm text-slate-500">Newest first</span>
              </div>
              <div className="mt-3 space-y-3" data-testid="activity">
                {notes === null ? <p className="text-sm text-slate-500">Could not load the notes.</p> : null}
                {rows.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No activity yet.</p>
                ) : (
                  <ol className="space-y-3">
                    {rows.map((r) => (
                      <ActivityItem key={r.id} row={r} />
                    ))}
                  </ol>
                )}
              </div>
            </section>
            <section id="contact-tasks" className="scroll-mt-4" data-testid="tasks">
              <Tasks locationId={loc} contactId={contact.id} onChange={setTasks} />
            </section>
            <section id="contact-notes" className="scroll-mt-4" data-testid="notes">
              <Notes locationId={loc} contactId={contact.id} onChange={setNotes} />
            </section>
          </main>

          <aside
            id="contact-details"
            className="h-fit scroll-mt-4 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-5"
            aria-labelledby="details-heading"
            data-testid="details"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="details-heading" className="text-xl font-semibold text-slate-900">
                Contact details
              </h2>
              {editing ? null : (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Edit
                </button>
              )}
            </div>
            {editing ? (
              <EditContactDetails
                key={contact.id}
                locationId={loc}
                contact={contact}
                onChanged={contactChanged}
                onClose={() => setEditing(false)}
              />
            ) : null}
            <dl className="mt-4 space-y-4 text-sm">
              {editing ? null : (
                <>
                  <Detail label="Name">{contact.name?.trim() || 'None saved'}</Detail>
                  <Detail label={contact.emails.length > 1 ? 'Emails' : 'Email'}>
                    {contact.emails.length ? contact.emails.map((e) => <div key={e}>{e}</div>) : 'None saved'}
                  </Detail>
                  <Detail label={contact.phones.length > 1 ? 'Phones' : 'Phone'}>
                    {contact.phones.length ? contact.phones.map((p) => <div key={p}>{formatPhone(p)}</div>) : 'None saved'}
                  </Detail>
                </>
              )}
              <Detail label="Lead source">{sourceText(contact.source)}</Detail>
              <Detail label="Linked deal">
                {deal === undefined ? 'Could not load deals' : deal ? `${deal.deal.name} (${deal.pipeline})` : 'No deal'}
              </Detail>
              {stage ? <Detail label="Deal stage">{stage}</Detail> : null}
            </dl>
            <div className="mt-5 space-y-3">
              <ContactOptOuts locationId={loc} contact={contact} optOuts={data.optOuts} onChanged={() => contactChanged(contact)} />
              <ContactState locationId={loc} contactId={contact.id} initialState={contact.state} />
              <ContactOwner locationId={loc} contactId={contact.id} initialOwnerId={contact.owner_id} />

              <ContactAutomations key={`automations-${contact.id}`} locationId={loc} contact={contact} onChanged={() => contactChanged(contact)} />
              <ContactReferrer
                key={contact.id}
                locationId={loc}
                contact={contact}
                referrals={data.referrals}
                onChanged={() => contactChanged(contact)}
              />
              <ContactTags locationId={loc} contactId={contact.id} initialTags={contact.tags} />
              <ContactCustomFields locationId={loc} contactId={contact.id} initialValues={contact.custom_fields} />
            </div>
          </aside>
        </div>
      </div>
      {merging ? (
        <MergeContactDialog
          locationId={loc}
          contact={contact}
          onCancel={() => setMerging(false)}
          onMerged={() => {
            setMerging(false)
            setMerges((n) => n + 1)
          }}
        />
      ) : null}
      {confirming ? (
        <ConfirmDeleteContactDialog name={name} onCancel={() => setConfirming(false)} onConfirm={archive} />
      ) : null}
    </div>
  )
}

function MoreMenu({
  open,
  setOpen,
  onMerge,
  onDelete,
}: {
  open: boolean
  setOpen: (v: boolean) => void
  onMerge: () => void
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
        <div role="menu" className="absolute right-0 z-20 mt-2 w-60 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <button
            type="button"
            role="menuitem"
            onClick={onMerge}
            className="block w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
          >
            Merge with another contact…
          </button>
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

function NextAction({
  task,
  tasksLoaded,
  onGo,
}: {
  task: ContactTask | null
  tasksLoaded: boolean
  onGo: (add: boolean) => void
}) {
  const overdue = task?.due_at ? new Date(task.due_at).getTime() < Date.now() : false
  const when = !task ? null : task.due_at ? `${overdue ? 'Overdue since' : 'Due'} ${dueText(task.due_at)}` : 'No due date'
  return (
    <section
      aria-label="Next action"
      className="rounded-2xl bg-ink p-5 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:p-7"
      data-testid="next-action"
    >
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-lime">
          Next action{when ? ` · ${when}` : ''}
        </p>
        <h2 className="mt-1 text-2xl font-semibold leading-tight sm:text-4xl">
          {task ? task.title : tasksLoaded ? 'No next action yet' : 'Could not load the tasks'}
        </h2>
        <p className="mt-2 text-sm text-white/80 sm:text-base">
          {task
            ? task.body?.trim() || 'No reason written on this task.'
            : tasksLoaded
              ? 'Add a task below and the one due soonest shows here.'
              : 'Reload the page to try again.'}
        </p>
      </div>
      {task || tasksLoaded ? (
        <button
          type="button"
          onClick={() => onGo(!task)}
          className="mt-4 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-lime px-4 py-2 text-sm font-semibold text-ink hover:bg-lime-soft sm:mt-0"
        >
          {task ? 'Go to tasks' : 'Add a task'} <ArrowDownRight className="h-4 w-4" />
        </button>
      ) : null}
    </section>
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
    <li id={`activity-${row.about}`} className="flex scroll-mt-4 gap-3 rounded-xl border border-slate-200 bg-white p-4 target:border-brand-600">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-semibold text-slate-900">{row.title}</p>
          <time dateTime={row.at} title={relativeTime(row.at)} className="shrink-0 text-xs text-slate-500">
            {whenText(row.at)}
          </time>
        </div>
        {row.detail ? (
          <p className="mt-0.5 break-words text-sm text-slate-700">{quoted ? `“${row.detail}”` : row.detail}</p>
        ) : null}
        {row.by ? <p className="mt-0.5 text-xs text-slate-500">{row.by}</p> : null}
      </div>
    </li>
  )
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words font-semibold text-slate-900">{children}</dd>
    </div>
  )
}

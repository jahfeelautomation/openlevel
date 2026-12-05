import { Mail, type LucideIcon, Megaphone, MessageSquare, Plus, Send } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import {
  ApiError,
  type CampaignDelivery,
  type CampaignRecipient,
  type CampaignSummary,
  type Contact,
  type ContactList,
  type NewCampaign,
  api,
} from '../../lib/api'
import { cn, relativeTime } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { NewCampaignDialog } from './NewCampaignDialog'

/** The banner after a send attempt: the saved results, or why it did not start. */
type SendNotice = { kind: 'success' | 'error'; text: string }

// Concrete fallback (not a Record lookup) so noUncheckedIndexedAccess stays happy.
const SMS_META = { label: 'SMS', icon: MessageSquare, tile: 'bg-brand-50 text-brand-600' }
const CHANNEL_META: Record<string, { label: string; icon: LucideIcon; tile: string }> = {
  sms: SMS_META,
  email: { label: 'Email', icon: Mail, tile: 'bg-violet-50 text-violet-600' },
}
const channelMeta = (channel: string) => CHANNEL_META[channel] ?? SMS_META

/** How often to check a campaign that is still sending. */
const REFRESH_MS = 5000

/** Plain counts, such as "2 sent, 1 skipped". Only counts above zero are shown. */
function describeDelivery(d: CampaignDelivery): string {
  const parts: [number, string][] = [
    [d.sent, 'sent'],
    [d.skipped, 'skipped'],
    [d.failed, 'failed'],
    [d.uncertain, 'not confirmed'],
    [d.waiting + d.sending, 'to go'],
  ]
  return parts.flatMap(([n, label]) => (n > 0 ? [`${n} ${label}`] : [])).join(', ')
}

export function MarketingPage() {
  const { current } = useTenant()
  const loc = current?.id

  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([])
  const [contacts, setContacts] = useState<Contact[]>([])
  const [lists, setLists] = useState<ContactList[]>([])
  const [status, setStatus] = useState<'loading' | 'ready'>('loading')
  const [showDialog, setShowDialog] = useState(false)
  const [sendingId, setSendingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<SendNotice | null>(null)
  // React updates the buttons after a click, so this stops a second click in the same instant.
  const busy = useRef(false)
  // A late answer must not change the screen after switching sub-accounts.
  const locRef = useRef(loc)
  locRef.current = loc

  useEffect(() => {
    if (!loc) return
    let active = true
    setStatus('loading')
    setNotice(null)
    Promise.all([api.campaigns(loc), api.contacts(loc)])
      .then(([c, ct]) => {
        if (!active) return
        setCampaigns(c.campaigns)
        setContacts(ct.contacts)
        setStatus('ready')
      })
      .catch(() => active && setStatus('ready'))
    // Saved lists are optional here: without them the dialog still offers everyone and tags.
    api
      .contactLists(loc)
      .then((r) => active && setLists(r.lists))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loc])

  const stats = useMemo(() => {
    const sent = campaigns.filter((c) => c.status === 'sent')
    const drafts = campaigns.filter((c) => c.status === 'draft')
    const messages = sent.reduce((n, c) => n + c.sent_count, 0)
    return { total: campaigns.length, sent: sent.length, drafts: drafts.length, messages }
  }, [campaigns])

  const reload = useCallback(async () => {
    if (!loc) return
    const c = await api.campaigns(loc)
    if (locRef.current === loc) setCampaigns(c.campaigns)
  }, [loc])

  const anySending = campaigns.some((c) => c.status === 'sending')
  useEffect(() => {
    if (!anySending) return
    const timer = setInterval(() => reload().catch(() => {}), REFRESH_MS)
    return () => clearInterval(timer)
  }, [anySending, reload])

  async function createCampaign(input: NewCampaign) {
    if (!loc) return
    await api.createCampaign(loc, input)
    setShowDialog(false)
    await reload()
  }

  async function send(id: string, action: 'sendCampaign' | 'continueCampaign') {
    if (!loc || busy.current) return
    busy.current = true
    setSendingId(id)
    setNotice(null)
    const show = (n: SendNotice) => locRef.current === loc && setNotice(n)
    try {
      const { delivery } = await api[action](loc, id)
      const problems = delivery.failed + delivery.uncertain > 0
      show({ kind: problems ? 'error' : 'success', text: `Results: ${describeDelivery(delivery)}.` })
    } catch (err) {
      show({
        kind: 'error',
        text:
          err instanceof ApiError && err.status < 500
            ? err.message
            : 'The connection was lost or the server had a problem. Some messages may have gone out. Check the status below.',
      })
    } finally {
      // The saved status is what counts, so show it even after an error.
      await reload().catch(() => {})
      busy.current = false
      setSendingId(null)
    }
  }

  if (!loc) return <Empty message="Select a sub-account to view marketing." />
  if (status === 'loading') return <PageSpinner />

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-3.5">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Marketing</h1>
          <p className="text-xs text-slate-500">SMS &amp; email campaigns to your contacts</p>
        </div>
        <Button size="sm" onClick={() => setShowDialog(true)}>
          <Plus className="h-4 w-4" />
          New campaign
        </Button>
      </header>

      <div className="ol-scroll min-h-0 flex-1 overflow-y-auto bg-slate-50 px-6 py-5">
        <div className="mx-auto max-w-4xl space-y-5">
          {notice ? (
            <div
              className={cn(
                'rounded-xl border px-4 py-2.5 text-xs',
                notice.kind === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-amber-200 bg-amber-50 text-amber-800',
              )}
            >
              {notice.text}
              {notice.kind === 'error' &&
              /no (email|sms) provider|not configured/i.test(notice.text) ? (
                <>
                  {' — '}
                  <Link to="/settings/sending" className="font-semibold underline">
                    connect a provider in Settings
                  </Link>
                </>
              ) : null}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Campaigns" value={stats.total} />
            <StatCard label="Sent" value={stats.sent} />
            <StatCard label="Drafts" value={stats.drafts} />
            <StatCard label="Messages sent" value={stats.messages} />
          </div>

          {campaigns.length === 0 ? (
            <EmptyCard onNew={() => setShowDialog(true)} />
          ) : (
            <div className="ol-scroll overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
              {/* min-w keeps columns readable and the Send button visible on narrow viewports */}
              <div className="min-w-[600px]">
                <div className="grid grid-cols-[1fr_5rem_6rem_7rem] items-center gap-4 border-b border-slate-100 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  <span>Campaign</span>
                  <span className="text-center">Channel</span>
                  <span className="text-center">Recipients</span>
                  <span className="text-right">Status</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {campaigns.map((c) => (
                    <CampaignRow
                      key={c.id}
                      loc={loc}
                      campaign={c}
                      contacts={contacts}
                      lists={lists}
                      sending={sendingId === c.id}
                      disabled={sendingId !== null}
                      onSend={() => send(c.id, 'sendCampaign')}
                      onContinue={() => send(c.id, 'continueCampaign')}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {showDialog && (
        <NewCampaignDialog
          contacts={contacts}
          lists={lists}
          onCancel={() => setShowDialog(false)}
          onCreate={createCampaign}
        />
      )}
    </div>
  )
}

function CampaignRow({
  loc,
  campaign,
  contacts,
  lists,
  sending,
  disabled,
  onSend,
  onContinue,
}: {
  loc: string
  campaign: CampaignSummary
  contacts: Contact[]
  lists: ContactList[]
  sending: boolean
  disabled: boolean
  onSend: () => void
  onContinue: () => void
}) {
  const [showProblems, setShowProblems] = useState(false)
  const { delivery } = campaign
  const hasProblems = delivery.skipped + delivery.failed + delivery.uncertain > 0
  const meta = channelMeta(campaign.channel)
  const Icon = meta.icon
  const isDraft = campaign.status === 'draft'
  const listName = campaign.audience_list_id ? lists.find((l) => l.id === campaign.audience_list_id)?.name : undefined
  const audience = campaign.audience_list_id
    ? `List: ${listName ?? 'a list that no longer exists'}`
    : campaign.audience_tag
      ? `Segment: ${campaign.audience_tag}`
      : 'All contacts'
  const subline =
    campaign.channel === 'email' && campaign.subject
      ? `${audience} · ${campaign.subject}`
      : audience

  return (
    <div data-campaign={campaign.id} data-status={campaign.status}>
      <div className="grid grid-cols-[1fr_5rem_6rem_7rem] items-center gap-4 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', meta.tile)}
          >
            <Icon className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-slate-900">{campaign.name}</p>
            <p className="truncate text-xs text-slate-500">{subline}</p>
            {isDraft ? null : (
              <p className="text-xs text-slate-600">
                {describeDelivery(delivery)}
                {hasProblems ? (
                  <button
                    type="button"
                    className="ml-2 font-medium text-brand-600 underline"
                    aria-expanded={showProblems}
                    onClick={() => setShowProblems((x) => !x)}
                  >
                    {showProblems ? 'Hide details' : 'Show details'}
                  </button>
                ) : null}
              </p>
            )}
          </div>
        </div>

        <div className="text-center">
          <Badge variant={campaign.channel === 'email' ? 'slate' : 'brand'}>{meta.label}</Badge>
        </div>

        <div className="text-center text-sm">
          {!isDraft ? (
            <span className="font-medium text-slate-900">{campaign.recipient_count}</span>
          ) : (
            <span className="text-slate-400">—</span>
          )}
        </div>

        <div className="flex items-center justify-end">
          {isDraft ? (
            <Button size="sm" variant="outline" onClick={onSend} disabled={disabled}>
              <Send className="h-3.5 w-3.5" />
              {sending ? 'Sending…' : 'Send'}
            </Button>
          ) : campaign.status === 'sending' ? (
            <div className="space-y-1 text-right">
              <Badge variant="amber">{campaign.can_continue ? 'Stopped' : 'Sending'}</Badge>
              {campaign.can_continue ? (
                <Button size="sm" variant="outline" onClick={onContinue} disabled={disabled}>
                  {sending ? 'Sending…' : 'Continue'}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="text-right">
              <Badge variant="green">Sent</Badge>
              <p className="mt-0.5 text-[11px] text-slate-400">{relativeTime(campaign.sent_at)}</p>
            </div>
          )}
        </div>
      </div>
      {campaign.can_continue ? (
        <p className="px-4 pb-3 text-xs text-amber-800">
          Sending stopped partway. Continue messages only the people who are still waiting. Anyone who
          may already have been messaged is marked not confirmed and is not messaged again.
        </p>
      ) : null}
      {showProblems ? <CampaignProblems loc={loc} campaign={campaign} contacts={contacts} /> : null}
    </div>
  )
}

const PROBLEM_LABELS: Partial<Record<CampaignRecipient['status'], string>> = {
  failed: 'Failed',
  uncertain: 'Not confirmed',
  skipped: 'Skipped',
}

/** Who was skipped, refused or not confirmed, and why. */
function CampaignProblems({
  loc,
  campaign,
  contacts,
}: {
  loc: string
  campaign: CampaignSummary
  contacts: Contact[]
}) {
  const [recipients, setRecipients] = useState<CampaignRecipient[] | 'loading' | 'error'>('loading')

  // updated_at changes with every result, so an open list stays current.
  useEffect(() => {
    let active = true
    api
      .campaign(loc, campaign.id)
      .then((r) => active && setRecipients(r.recipients))
      .catch(() => active && setRecipients('error'))
    return () => {
      active = false
    }
  }, [loc, campaign.id, campaign.updated_at])

  if (recipients === 'loading') return <p className="px-4 pb-3 text-xs text-slate-500">Loading…</p>
  if (recipients === 'error') {
    return <p className="px-4 pb-3 text-xs text-amber-800">Could not load the details.</p>
  }
  return (
    <ul className="space-y-1 px-4 pb-3 text-xs text-slate-600">
      {recipients
        .filter((r) => PROBLEM_LABELS[r.status])
        .map((r) => (
          <li key={r.id}>
            <span className="font-medium text-slate-900">
              {contacts.find((x) => x.id === r.contact_id)?.name ?? r.address ?? 'Unknown contact'}
            </span>
            {`: ${PROBLEM_LABELS[r.status]}${r.detail ? ` (${r.detail})` : ''}`}
          </li>
        ))}
    </ul>
  )
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
    </div>
  )
}

function EmptyCard({ onNew }: { onNew: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-200 bg-white px-6 py-16 text-center">
      <Megaphone className="h-8 w-8 text-slate-300" />
      <div>
        <p className="text-sm font-medium text-slate-900">No campaigns yet</p>
        <p className="mt-0.5 text-xs text-slate-500">
          Send your first SMS or email blast to your contacts.
        </p>
      </div>
      <Button size="sm" onClick={onNew}>
        <Plus className="h-4 w-4" />
        New campaign
      </Button>
    </div>
  )
}

function Empty({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <p className="max-w-xs text-sm text-slate-400">{message}</p>
    </div>
  )
}

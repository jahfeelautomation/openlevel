import { ExternalLink, Eye, Globe, type LucideIcon, Users } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import {
  type SiteStatsDay,
  type SiteStatsResponse,
  type SiteStatsRow,
  type SiteStatsSite,
  api,
} from '../../lib/api'
import { useTenant } from '../../state/location'
import { AllSitesOverview } from './AllSitesOverview'

const fmt = (n: number) => n.toLocaleString()

export function SiteStatsPage() {
  const { current } = useTenant()
  const loc = current?.id

  const [data, setData] = useState<SiteStatsResponse | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready'>('loading')
  const [editing, setEditing] = useState(false)
  const [view, setView] = useState<'all' | 'account'>('all')

  const load = useCallback(() => {
    if (!loc) return () => {}
    let active = true
    setStatus('loading')
    api
      .siteStats(loc)
      .then((r) => {
        if (!active) return
        setData(r)
        setStatus('ready')
      })
      .catch(() => {
        if (!active) return
        setData(null)
        setStatus('ready')
      })
    return () => {
      active = false
    }
  }, [loc])

  useEffect(() => load(), [load])

  if (!loc) return <Empty message="Select a sub-account to view its site stats." />
  if (status === 'loading') return <PageSpinner />
  if (!data) return <Empty message="Couldn't load site stats right now." />

  const { state, stats, setting, canConfigure } = data
  const showAll = canConfigure && view === 'all'
  const showPicker = canConfigure && state !== 'no_source' && (editing || state !== 'ready')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-6 py-3.5">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Site stats</h1>
          <p className="text-xs text-slate-500">
            {showAll ? 'Every website, last 30 days' : stats ? `Visits to ${stats.domain || stats.name}` : `Website visits for ${current?.name ?? 'this sub-account'}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canConfigure ? (
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs font-medium" role="tablist">
              {(['all', 'account'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={view === v}
                  onClick={() => setView(v)}
                  className={`rounded px-3 py-1 ${view === v ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
                >
                  {v === 'all' ? 'All sites' : 'This account'}
                </button>
              ))}
            </div>
          ) : null}
          {canConfigure && view === 'account' && state === 'ready' && !editing ? (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              Change website
            </Button>
          ) : null}
          {setting.dashboardUrl ? (
            <a
              href={setting.dashboardUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Full dashboard <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      </header>

      <div className="ol-scroll min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-5xl space-y-5">
          {showAll ? <AllSitesOverview loc={loc} /> : null}
          {!showAll && state === 'no_source' ? (
            <Notice
              title="Website stats are not connected"
              body={
                canConfigure
                  ? 'This server has no stats database set up yet. Whoever runs the server can connect one by following docs/site-stats.md.'
                  : 'Ask the account owner to connect website stats.'
              }
            />
          ) : null}
          {!showAll && state === 'no_site' && !canConfigure ? (
            <Notice title="No website chosen yet" body="Ask the account owner to choose which website belongs here." />
          ) : null}
          {!showAll && state === 'unavailable' ? (
            <Notice
              title="Stats are not available right now"
              body="The stats database did not answer, or the chosen website is no longer there. Try again in a minute."
            />
          ) : null}

          {!showAll && showPicker ? (
            <SitePicker
              loc={loc}
              websiteId={setting.websiteId}
              dashboardUrl={setting.dashboardUrl}
              onCancel={state === 'ready' ? () => setEditing(false) : undefined}
              onSaved={() => {
                setEditing(false)
                load()
              }}
            />
          ) : null}

          {showAll ? null : stats ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatCard label="Last 24 hours" icon={Users} visitors={stats.last24h.visitors} views={stats.last24h.views} />
                <StatCard label="Last 7 days" icon={Users} visitors={stats.last7d.visitors} views={stats.last7d.views} />
                <StatCard label="Last 30 days" icon={Eye} visitors={stats.last30d.visitors} views={stats.last30d.views} />
              </div>
              <DailyChart days={stats.daily} />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <RowList title="Where visitors came from" sub="First page of each visit, last 30 days" rows={stats.sources} empty="No visits yet." />
                <RowList title="Top pages" sub="Page views, last 30 days" rows={stats.topPages} empty="No page views yet." />
                <RowList title="Actions on the site" sub="Tracked clicks and steps, last 30 days" rows={stats.actions} empty="No tracked actions yet." />
                <RowList title="New contacts by source" sub="Added to this account, last 30 days" rows={data.contactsBySource} empty="No new contacts in the last 30 days." />
              </div>
            </>
          ) : (
            <RowList title="New contacts by source" sub="Added to this account, last 30 days" rows={data.contactsBySource} empty="No new contacts in the last 30 days." />
          )}
        </div>
      </div>
    </div>
  )
}

function StatCard({ label, icon: Icon, visitors, views }: { label: string; icon: LucideIcon; visitors: number; views: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          <Icon className="h-5 w-5" />
        </span>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      </div>
      <p className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">{fmt(visitors)}</p>
      <p className="mt-0.5 text-xs text-slate-500">
        {visitors === 1 ? 'visitor' : 'visitors'} · {fmt(views)} page {views === 1 ? 'view' : 'views'}
      </p>
    </div>
  )
}

function DailyChart({ days }: { days: SiteStatsDay[] }) {
  if (days.length === 0) return null
  const max = Math.max(1, ...days.map((d) => d.visitors))
  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">Visitors by day</h2>
        <p className="text-xs text-slate-500">Days with at least one visit, last 30 days</p>
      </div>
      <div className="flex h-40 items-end gap-1 px-5 pt-4" role="img" aria-label="Visitors by day">
        {days.map((d) => (
          <div
            key={d.day}
            title={`${d.day}: ${fmt(d.visitors)} visitors, ${fmt(d.views)} page views`}
            className="min-w-0 flex-1 rounded-t bg-brand-500"
            style={{ height: `${Math.max(2, Math.round((d.visitors / max) * 100))}%` }}
          />
        ))}
      </div>
      <div className="flex justify-between px-5 pb-3 pt-1.5 text-[11px] text-slate-400">
        <span>{days[0]?.day}</span>
        <span>Busiest day: {fmt(max)}</span>
        <span>{days[days.length - 1]?.day}</span>
      </div>
    </div>
  )
}

function RowList({ title, sub, rows, empty }: { title: string; sub: string; rows: SiteStatsRow[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-500">{sub}</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-400">{empty}</p>
      ) : (
        <ul className="space-y-3 px-5 py-4">
          {rows.map((r) => (
            <li key={r.label}>
              <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-slate-800">{r.label}</span>
                <span className="font-medium text-slate-900">{fmt(r.count)}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.round((r.count / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function SitePicker(props: {
  loc: string
  websiteId: string
  dashboardUrl: string
  onSaved: () => void
  onCancel?: () => void
}) {
  const [sites, setSites] = useState<SiteStatsSite[] | null>(null)
  const [websiteId, setWebsiteId] = useState(props.websiteId)
  const [dashboardUrl, setDashboardUrl] = useState(props.dashboardUrl)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    api
      .siteStatsSites(props.loc)
      .then((r) => active && setSites(r.sites))
      .catch((e: unknown) => {
        if (!active) return
        setSites([])
        setError(e instanceof Error ? e.message : 'Could not load the list of websites.')
      })
    return () => {
      active = false
    }
  }, [props.loc])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await api.setSiteStatsSetting(props.loc, { websiteId, dashboardUrl: dashboardUrl.trim() })
      props.onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  const field = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900'
  return (
    <form onSubmit={save} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2">
        <Globe className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-semibold text-slate-900">Which website belongs to this account?</h2>
      </div>
      <label className="mt-4 block text-xs font-medium text-slate-600">
        Website
        <select className={field} value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} disabled={sites === null}>
          <option value="">{sites === null ? 'Loading...' : 'None'}</option>
          {(sites ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.domain ? ` (${s.domain})` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-3 block text-xs font-medium text-slate-600">
        Link to the full dashboard (optional)
        <input
          className={field}
          type="url"
          inputMode="url"
          placeholder="https://"
          value={dashboardUrl}
          onChange={(e) => setDashboardUrl(e.target.value)}
        />
      </label>
      {error ? <p className="mt-3 text-sm text-rose-600">{error}</p> : null}
      <div className="mt-4 flex gap-2">
        <Button type="submit" size="sm" disabled={saving || sites === null}>
          {saving ? 'Saving...' : 'Save'}
        </Button>
        {props.onCancel ? (
          <Button type="button" variant="outline" size="sm" onClick={props.onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  )
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-8 text-center">
      <Globe className="mx-auto h-8 w-8 text-slate-300" />
      <p className="mt-2 text-sm font-medium text-slate-900">{title}</p>
      <p className="mx-auto mt-0.5 max-w-md text-xs text-slate-500">{body}</p>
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

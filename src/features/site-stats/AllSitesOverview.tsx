import { Globe } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PageSpinner } from '../../components/ui/spinner'
import { type SiteOverviewEntry, type SiteOverviewResponse, type SiteStatsDay, type SiteStatsRow, api } from '../../lib/api'

const fmt = (n: number) => n.toLocaleString()

/** Every website in the stats install on one page: numbers, trend, top pages and referrers. Owner-only. */
export function AllSitesOverview({ loc }: { loc: string }) {
  const [data, setData] = useState<SiteOverviewResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    api
      .siteOverview(loc)
      .then((r) => active && setData(r))
      .catch(() => active && setFailed(true))
    return () => {
      active = false
    }
  }, [loc])

  if (failed) return <Message title="Couldn't load the websites" body="Try again in a minute." />
  if (!data) return <PageSpinner />
  if (data.state === 'no_source') {
    return <Message title="Website stats are not connected" body="This server has no stats database set up yet. See docs/site-stats.md." />
  }
  if (data.state === 'unavailable') {
    return <Message title="Stats are not available right now" body="The stats database did not answer. Try again in a minute." />
  }

  return (
    <div className="space-y-5" data-testid="all-sites">
      {data.sites.map((site) => (
        <SiteCard key={site.id} site={site} />
      ))}
      {data.notTracked.length > 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-4">
          <p className="text-sm font-semibold text-slate-900">Not tracked yet</p>
          <p className="mt-0.5 text-xs text-slate-500">These sites are not sending any visits to the stats tool.</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {data.notTracked.map((d) => (
              <li key={d} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                {d}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function SiteCard({ site }: { site: SiteOverviewEntry }) {
  const s = site.stats
  const title = site.domain || site.name
  const others = site.hostnames.filter((h) => h.replace(/^www\./, '') !== title.replace(/^www\./, ''))
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-label={title}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-slate-900">{title}</h2>
          {others.length > 0 ? <p className="truncate text-xs text-slate-500">Also counts {others.join(', ')}</p> : null}
        </div>
        {site.state === 'tracked' ? (
          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">Tracked</span>
        ) : site.state === 'not_tracked' ? (
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">Not tracked</span>
        ) : (
          <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-medium text-rose-700">Unavailable</span>
        )}
      </header>
      {site.state === 'tracked' && s ? (
        <div className="grid gap-5 px-5 py-4 lg:grid-cols-[1.1fr_1fr_1fr]">
          <div>
            <div className="grid grid-cols-3 gap-3">
              <Figure label="Visitors 30d" value={s.last30d.visitors} />
              <Figure label="Page views 30d" value={s.last30d.views} />
              <Figure label="Visitors 24h" value={s.last24h.visitors} />
            </div>
            <Trend days={s.daily} />
          </div>
          <Rows title="Top pages" rows={s.topPages.slice(0, 5)} />
          <Rows title="Referrers" rows={s.sources.slice(0, 5)} />
        </div>
      ) : (
        <p className="px-5 py-5 text-sm text-slate-500">
          {site.state === 'not_tracked'
            ? 'Not tracked: the website is set up in the stats tool but no visits arrived in the last 30 days. Its tracking snippet is missing or the site has no traffic.'
            : 'The stats database did not answer for this website. Try again in a minute.'}
        </p>
      )}
    </section>
  )
}

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">{fmt(value)}</p>
    </div>
  )
}

function Trend({ days }: { days: SiteStatsDay[] }) {
  if (days.length === 0) return null
  const max = Math.max(1, ...days.map((d) => d.visitors))
  return (
    <div className="mt-4">
      <div className="flex h-16 items-end gap-0.5" role="img" aria-label="Visitors by day, last 30 days">
        {days.map((d) => (
          <div
            key={d.day}
            title={`${d.day}: ${fmt(d.visitors)} visitors, ${fmt(d.views)} page views`}
            className="min-w-0 flex-1 rounded-t bg-brand-500"
            style={{ height: `${Math.max(3, Math.round((d.visitors / max) * 100))}%` }}
          />
        ))}
      </div>
      <p className="mt-1 text-[11px] text-slate-400">
        Visitors per day · {days[0]?.day} to {days[days.length - 1]?.day} · busiest {fmt(max)}
      </p>
    </div>
  )
}

function Rows({ title, rows }: { title: string; rows: SiteStatsRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</p>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-slate-400">Nothing yet.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {rows.map((r) => (
            <li key={r.label}>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-slate-800">{r.label}</span>
                <span className="font-medium text-slate-900">{fmt(r.count)}</span>
              </div>
              <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.round((r.count / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-8 text-center">
      <Globe className="mx-auto h-8 w-8 text-slate-300" />
      <p className="mt-2 text-sm font-medium text-slate-900">{title}</p>
      <p className="mx-auto mt-0.5 max-w-md text-xs text-slate-500">{body}</p>
    </div>
  )
}

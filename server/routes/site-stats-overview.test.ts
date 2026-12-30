import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { FakeDatabase } from '../db/fake-database'
import {
  type SiteStats,
  type SiteStatsSource,
  buildSiteOverview,
  umamiSiteStats,
} from '../lib/site-stats'
import { siteStatsRoute } from './site-stats'

const A = '11111111-2222-4333-8444-555555555555'
const B = '22222222-2222-4333-8444-555555555555'

const stats = (name: string, domain: string, v30: number): SiteStats => ({
  name,
  domain,
  last24h: { visitors: Math.min(v30, 2), views: Math.min(v30, 3) },
  last7d: { visitors: Math.min(v30, 9), views: Math.min(v30, 14) },
  last30d: { visitors: v30, views: v30 * 2 },
  daily: v30 ? [{ day: '2026-12-20', visitors: v30, views: v30 * 2 }] : [],
  sources: v30 ? [{ label: 'instagram.com', count: v30 }] : [],
  topPages: v30 ? [{ label: '/', count: v30 * 2 }] : [],
  actions: [],
})

function source(over: Partial<SiteStatsSource> = {}): SiteStatsSource {
  return {
    sites: async () => [
      { id: A, name: 'Alpha', domain: 'alpha.example' },
      { id: B, name: 'Beta', domain: 'beta.example' },
    ],
    stats: async (id) => (id === A ? stats('Alpha', 'alpha.example', 20) : stats('Beta', 'beta.example', 0)),
    hostnames: async (id) => (id === A ? ['alpha.example', 'www.alias.example'] : []),
    ...over,
  }
}

test('overview lists every website, marks the empty one not tracked, and covers aliases by hostname', async () => {
  const o = await buildSiteOverview(source(), ['alpha.example', 'alias.example', 'ghost.example'])
  expect(o.sites.map((s) => [s.name, s.state])).toEqual([
    ['Alpha', 'tracked'],
    ['Beta', 'not_tracked'],
  ])
  expect(o.sites[0]?.hostnames).toEqual(['alpha.example', 'www.alias.example'])
  // alias.example is covered by Alpha's hostnames (www stripped); ghost.example is in no website at all.
  expect(o.notTracked).toEqual(['ghost.example'])
})

test('a website that fails to read shows as unavailable without hiding the others', async () => {
  const o = await buildSiteOverview(
    source({
      stats: async (id) => {
        if (id === B) throw new Error('timeout')
        return stats('Alpha', 'alpha.example', 5)
      },
    }),
    [],
  )
  expect(o.sites.map((s) => [s.name, s.state])).toEqual([
    ['Alpha', 'tracked'],
    ['Beta', 'unavailable'],
  ])
})

test('a source with no hostnames reader still builds the overview', async () => {
  const s = source()
  s.hostnames = undefined
  const o = await buildSiteOverview(s, ['alpha.example', 'other.example'])
  expect(o.sites[0]?.hostnames).toEqual([])
  expect(o.notTracked).toEqual(['other.example'])
})

function harness(db: FakeDatabase, deps: Partial<Parameters<typeof siteStatsRoute>[0]> = {}) {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', 'locA')
    await next()
  })
  app.route('/', siteStatsRoute({ db, siteStats: source(), ...deps }))
  return app
}
const operator = (role: string) => [{ id: 'op1', email: 'a@b.c', name: 'A', role, password_hash: 'x' }]

test('GET /overview is owner-only', async () => {
  const db = new FakeDatabase()
  db.enqueue(operator('member'))
  expect((await harness(db).request('/overview')).status).toBe(403)
})

test('GET /overview says no_source when stats are not connected', async () => {
  const db = new FakeDatabase()
  db.enqueue(operator('owner'))
  const res = await harness(db, { siteStats: undefined }).request('/overview')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ state: 'no_source', sites: [], notTracked: [] })
})

test('GET /overview caches for a short time, then reads again', async () => {
  let reads = 0
  let now = 1_000_000
  const counting = source({
    stats: async () => {
      reads += 1
      return stats('Alpha', 'alpha.example', 4)
    },
  })
  const shared = new Map()
  const get = async () => {
    const db = new FakeDatabase()
    db.enqueue(operator('owner'))
    return harness(db, { siteStats: counting, now: () => now, expectedDomains: ['x.example'], cache: shared }).request('/overview')
  }
  const first = (await (await get()).json()) as { state: string; notTracked: string[] }
  expect(first.state).toBe('ready')
  expect(first.notTracked).toEqual(['x.example'])
  const afterFirst = reads
  await get()
  expect(reads).toBe(afterFirst) // served from cache
  now += 61_000
  await get()
  expect(reads).toBeGreaterThan(afterFirst)
})

test('the Umami hostnames reader asks only for this website and returns clean names', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ hostname: 'Alpha.example' }, { hostname: '' }, { hostname: null }, { hostname: 'alpha.example' }])
  const names = await umamiSiteStats(db).hostnames?.(A)
  expect(names).toEqual(['alpha.example'])
  expect(db.calls[0]?.params).toEqual([A])
  expect(db.calls[0]?.sql).toContain('website_id = $1::uuid')
  expect(db.calls[0]?.sql).toContain('hostname')
})

test('a missing hostname grant does not turn a working website into unavailable', async () => {
  const o = await buildSiteOverview(
    source({
      hostnames: async () => {
        throw new Error('permission denied for column hostname')
      },
    }),
    [],
  )
  expect(o.sites[0]?.state).toBe('tracked')
  expect(o.sites[0]?.hostnames).toEqual([])
})

test('a website that could not be read never makes its own domain look untracked', async () => {
  const o = await buildSiteOverview(
    source({
      stats: async (id) => {
        if (id === B) throw new Error('timeout')
        return stats('Alpha', 'alpha.example', 5)
      },
    }),
    ['beta.example'],
  )
  expect(o.notTracked).toEqual([])
})

test('a failed read is shown but not cached, and at-once requests share one read', async () => {
  let reads = 0
  let fail = true
  const flaky = source({
    stats: async (id) => {
      reads += 1
      if (id === B && fail) throw new Error('timeout')
      return stats('X', 'x.example', 3)
    },
  })
  const shared = new Map()
  const get = () => {
    const db = new FakeDatabase()
    db.enqueue(operator('owner'))
    return harness(db, { siteStats: flaky, cache: shared }).request('/overview')
  }
  const first = (await (await get()).json()) as { sites: { state: string }[] }
  expect(first.sites.map((s) => s.state)).toEqual(['tracked', 'unavailable'])
  const readsAfterFirst = reads
  fail = false
  const second = (await (await get()).json()) as { sites: { state: string }[] }
  expect(reads).toBeGreaterThan(readsAfterFirst) // the failure was not cached
  expect(second.sites.map((s) => s.state)).toEqual(['tracked', 'tracked'])
})

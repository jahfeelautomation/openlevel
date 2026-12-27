import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { FakeDatabase } from '../db/fake-database'
import { type SiteStats, type SiteStatsSource, umamiSiteStats } from '../lib/site-stats'
import { siteStatsRoute } from './site-stats'

const SITE = '11111111-2222-4333-8444-555555555555'

const STATS: SiteStats = {
  name: 'Demo',
  domain: 'demo.example',
  last24h: { visitors: 2, views: 3 },
  last7d: { visitors: 9, views: 14 },
  last30d: { visitors: 20, views: 31 },
  daily: [{ day: '2026-12-20', visitors: 4, views: 6 }],
  sources: [{ label: 'instagram.com', count: 12 }],
  topPages: [{ label: '/', count: 20 }],
  actions: [{ label: 'demo-open', count: 3 }],
}

function harness(db: FakeDatabase, siteStats?: SiteStatsSource, locationId = 'locA') {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', locationId)
    await next()
  })
  app.route('/', siteStatsRoute({ db, siteStats }))
  return app
}

const operator = (role: string) => [{ id: 'op1', email: 'a@b.c', name: 'A', role, password_hash: 'x' }]
const source = (over: Partial<SiteStatsSource> = {}): SiteStatsSource => ({
  sites: async () => [{ id: SITE, name: 'Demo', domain: 'demo.example' }],
  stats: async () => STATS,
  ...over,
})

// GET / queries in order: 0 operator, 1 location setting, 2 contacts by source.
function seedGet(db: FakeDatabase, role: string, setting: unknown) {
  db.enqueue(operator(role))
  db.enqueue([{ value: setting }])
  db.enqueue([{ label: 'Instagram', count: '4' }])
}

test('GET / returns the stats and the location-scoped contacts by source', async () => {
  const db = new FakeDatabase()
  seedGet(db, 'owner', { websiteId: SITE, dashboardUrl: 'https://stats.example/share/abc' })
  const seen: string[] = []
  const res = await harness(db, source({ stats: async (id) => (seen.push(id), STATS) })).request('/')
  expect(res.status).toBe(200)
  const body = (await res.json()) as Record<string, unknown>
  expect(body.state).toBe('ready')
  expect(body.canConfigure).toBe(true)
  expect(body.stats).toEqual(STATS)
  expect(body.contactsBySource).toEqual([{ label: 'Instagram', count: 4 }])
  expect(seen).toEqual([SITE])
  expect(db.calls[1]?.params).toEqual(['locA'])
  expect(db.calls[2]?.params).toEqual(['locA'])
  expect(db.calls[2]?.sql).toContain('location_id = $1')
})

test('GET / says so when the server has no stats database', async () => {
  const db = new FakeDatabase()
  seedGet(db, 'member', { websiteId: SITE, dashboardUrl: '' })
  const body = (await (await harness(db).request('/')).json()) as Record<string, unknown>
  expect(body.state).toBe('no_source')
  expect(body.canConfigure).toBe(false)
  expect(body.stats).toBeNull()
})

test('GET / says so when the location has no website, and never reads the stats', async () => {
  const db = new FakeDatabase()
  seedGet(db, 'owner', null)
  let read = false
  const body = (await (
    await harness(db, source({ stats: async () => ((read = true), STATS) })).request('/')
  ).json()) as Record<string, unknown>
  expect(body.state).toBe('no_site')
  expect(read).toBe(false)
})

test('GET / reports unavailable when the stats database fails, without a 500', async () => {
  const db = new FakeDatabase()
  seedGet(db, 'owner', { websiteId: SITE, dashboardUrl: '' })
  const res = await harness(
    db,
    source({
      stats: async () => {
        throw new Error('down')
      },
    }),
  ).request('/')
  expect(res.status).toBe(200)
  expect(((await res.json()) as { state: string }).state).toBe('unavailable')
})

test('only an owner may list websites or choose one', async () => {
  const db = new FakeDatabase()
  db.enqueue(operator('member'))
  expect((await harness(db, source()).request('/sites')).status).toBe(403)

  db.enqueue(operator('member'))
  const put = await harness(db, source()).request('/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ websiteId: SITE, dashboardUrl: '' }),
  })
  expect(put.status).toBe(403)
  expect(db.calls.some((call) => call.sql.includes('UPDATE'))).toBe(false)
})

test('an owner saves the website for their own location only', async () => {
  const db = new FakeDatabase()
  db.enqueue(operator('owner'))
  const res = await harness(db, source()).request('/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ websiteId: SITE, dashboardUrl: 'https://stats.example/share/abc' }),
  })
  expect(res.status).toBe(200)
  const update = db.calls.find((call) => call.sql.includes('UPDATE'))
  expect(update?.params[0]).toBe('locA')
  expect(JSON.parse(update?.params[1] as string)).toEqual({
    websiteId: SITE,
    dashboardUrl: 'https://stats.example/share/abc',
  })
})

test('a bad website id or a non-https link is refused', async () => {
  for (const body of [
    { websiteId: 'not-a-uuid', dashboardUrl: '' },
    { websiteId: SITE, dashboardUrl: 'http://stats.example/x' },
    { websiteId: SITE, dashboardUrl: 'javascript:alert(1)' },
  ]) {
    const db = new FakeDatabase()
    db.enqueue(operator('owner'))
    const res = await harness(db, source()).request('/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(res.status).toBe(400)
  }
})

test('the Umami reader scopes every query to the one website and maps the rows', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ name: 'Demo', domain: 'demo.example' }])
  db.enqueue([{ v1: '2', p1: '3', v7: '9', p7: '14', v30: '20', p30: '31' }])
  db.enqueue([{ day: '2026-12-20', visitors: '4', views: '6' }])
  db.enqueue([{ label: 'instagram.com', count: '12' }])
  db.enqueue([{ label: '/', count: '20' }])
  db.enqueue([{ label: 'demo-open', count: '3' }])
  expect(await umamiSiteStats(db).stats(SITE)).toEqual(STATS)
  expect(db.calls).toHaveLength(6)
  for (const call of db.calls) {
    expect(call.params).toEqual([SITE])
    expect(call.sql).toContain('website_id = $1::uuid')
  }
})

test('the Umami reader returns null for a website that is not in the install', async () => {
  const db = new FakeDatabase()
  db.enqueue([])
  expect(await umamiSiteStats(db).stats(SITE)).toBeNull()
  expect(db.calls).toHaveLength(1)
})

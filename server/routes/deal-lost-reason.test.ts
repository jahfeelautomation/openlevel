import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { opportunitiesRoute } from './opportunities'

// Why a deal was lost (workflows/deal-lost-reason/CONTEXT.md). The real deals route and SQL (PGlite).

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
type Row = Record<string, any>

const open: PGlite[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup() {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const loc of ['locA', 'locB']) {
    await db.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$1)', [loc])
    await db.query("INSERT INTO pipelines (id, location_id, name) VALUES ($1,$2,'Sales')", [`p-${loc}`, loc])
    await db.query("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name) VALUES ($1,$2,$3,'New')", [`s-${loc}`, loc, `p-${loc}`])
  }
  for (const [id, loc] of [['o1', 'locA'], ['o2', 'locA'], ['o3', 'locA'], ['ob', 'locB']]) {
    await db.query("INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, name) VALUES ($1,$2,$3,$4,'Sample deal')", [id, loc, `p-${loc}`, `s-${loc}`])
  }
  const dispatch = vi.fn(async () => {})
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', 'locA')
    await next()
  })
  app.route('/', opportunitiesRoute({ db, dispatch }))
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Row }
  }
  const deal = async (id = 'o1') => (await db.query<Row>('SELECT * FROM opportunities WHERE id=$1', [id]))[0]!
  const changes = async (id = 'o1') =>
    db.query<Row>('SELECT status, reason FROM opportunity_status_changes WHERE opportunity_id=$1 ORDER BY created_at', [id])
  return { db, send, deal, changes, dispatch }
}

test('marking a deal lost saves the reason, trimmed, on the deal and on its status change', async () => {
  const t = await setup()
  const r = await t.send('PATCH', '/o1', { status: 'lost', lostReason: '  Went with another buyer ' })
  expect(r.status).toBe(200)
  expect(r.body.opportunity).toMatchObject({ status: 'lost', lost_reason: 'Went with another buyer' })
  expect(await t.changes()).toEqual([{ status: 'lost', reason: 'Went with another buyer' }])
  expect(t.dispatch).toHaveBeenCalledTimes(1)
})

test('a reason is optional: blank or missing saves the deal as lost with no reason', async () => {
  const t = await setup()
  expect((await t.send('PATCH', '/o1', { status: 'lost' })).body.opportunity.lost_reason).toBeNull()
  expect((await t.send('PATCH', '/o2', { status: 'lost', lostReason: '   ' })).body.opportunity.lost_reason).toBeNull()
})

test('a reason only goes with Lost, and nothing is changed otherwise', async () => {
  const t = await setup()
  for (const status of ['won', 'open', 'abandoned']) {
    expect(await t.send('PATCH', '/o1', { status, lostReason: 'Price' })).toMatchObject({
      status: 400,
      body: { error: 'A reason can only be given when a deal is marked lost. Nothing was changed.' },
    })
  }
  expect(await t.send('PATCH', '/o1', { lostReason: 'Price' })).toMatchObject({ status: 400 })
  expect((await t.deal()).status).toBe('open')
  expect(await t.changes()).toEqual([])
})

test('reopening or winning a lost deal clears its reason, and the history keeps it', async () => {
  const t = await setup()
  await t.send('PATCH', '/o1', { status: 'lost', lostReason: 'Price' })
  await t.send('PATCH', '/o1', { status: 'open' })
  expect((await t.deal()).lost_reason).toBeNull()
  expect(await t.changes()).toEqual([{ status: 'lost', reason: 'Price' }, { status: 'open', reason: null }])
})

test('marking a deal lost again changes nothing, its reason included', async () => {
  const t = await setup()
  await t.send('PATCH', '/o1', { status: 'lost', lostReason: 'Price' })
  const again = await t.send('PATCH', '/o1', { status: 'lost', lostReason: 'Timing' })
  expect(again.status).toBe(200)
  expect((await t.deal()).lost_reason).toBe('Price')
  expect(await t.changes()).toHaveLength(1)
  expect(t.dispatch).toHaveBeenCalledTimes(1)
})

test('a reason longer than 300 characters is refused', async () => {
  const t = await setup()
  expect((await t.send('PATCH', '/o1', { status: 'lost', lostReason: 'x'.repeat(301) })).status).toBe(400)
  expect((await t.deal()).status).toBe('open')
})

test("the reasons list counts this location's lost deals by reason, most common first, and never another location's", async () => {
  const t = await setup()
  await t.send('PATCH', '/o1', { status: 'lost', lostReason: 'Price' })
  await t.send('PATCH', '/o2', { status: 'lost', lostReason: 'price' })
  await t.send('PATCH', '/o3', { status: 'lost', lostReason: 'Timing' })
  await t.db.query("UPDATE opportunities SET status='lost', lost_reason='Secret other reason' WHERE id='ob'")
  const r = await t.send('GET', '/lost-reasons')
  expect(r.status).toBe(200)
  expect(r.body.reasons).toEqual([
    { reason: 'Price', count: 2 },
    { reason: 'Timing', count: 1 },
  ])
})

test("another location's deal cannot be marked lost with a reason", async () => {
  const t = await setup()
  expect((await t.send('PATCH', '/ob', { status: 'lost', lostReason: 'Price' })).status).toBe(404)
  expect((await t.deal('ob')).status).toBe('open')
})

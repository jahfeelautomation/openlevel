import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, describe, expect, test } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { OpportunitiesRepo } from '../repos/opportunities-repo'
import { opportunitiesRoute } from './opportunities'

// The real deals route and SQL (PGlite). PGlite runs one query at a time, so the
// "between the check and the save" test proves the SQL condition, not how two
// Postgres connections behave at the same moment.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const NOT_HERE = "That contact isn't in this location. Nothing was changed."
const NOTHING = 'There was nothing to change.'
const STAGE_GONE = "That stage isn't in this pipeline anymore. Nothing was changed."

type Row = Record<string, any>

const open: PGlite[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup() {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const real = new PgliteDatabase(pg)
  // Runs once, just before the first query that matches.
  let before: { match: RegExp; run: () => Promise<unknown> } | null = null
  const db: Database = {
    async query<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (before?.match.test(sql)) {
        const { run } = before
        before = null
        await run()
      }
      return real.query<T>(sql, params)
    },
  }
  for (const loc of ['locA', 'locB']) {
    await real.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$1)', [loc])
    await real.query("INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Sample Person')", [`c-${loc}`, loc])
    await real.query("INSERT INTO pipelines (id, location_id, name) VALUES ($1,$2,'Sales')", [`p-${loc}`, loc])
    await real.query("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name) VALUES ($1,$2,$3,'New')", [
      `s-${loc}`,
      loc,
      `p-${loc}`,
    ])
  }
  await real.query(
    `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, updated_at)
     VALUES ('o1','locA','p-locA','s-locA','c-locA','Sample deal','2030-01-01T00:00:00Z')`,
  )
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', 'locA')
    await next()
  })
  app.route('/', opportunitiesRoute({ db }))
  const send = async (method: string, path: string, body: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Row }
  }
  const deal = async (id = 'o1') =>
    (await real.query<Row>('SELECT * FROM opportunities WHERE id=$1', [id]))[0]
  const count = async () => Number((await real.query<Row>('SELECT count(*) AS n FROM opportunities'))[0]!.n)
  return { db, real, send, deal, count, setBefore: (b: typeof before) => (before = b) }
}

const newDeal = (contactId?: string | null) => ({
  pipelineId: 'p-locA',
  stageId: 's-locA',
  name: 'New deal',
  ...(contactId === undefined ? {} : { contactId }),
})

describe('rule 8: a deal only ever points at a contact in its own location', () => {
  test.each([
    ['in another location', 'c-locB'],
    ['that does not exist', 'c-missing'],
  ])('a new deal with a contact %s is refused and nothing is saved', async (_label, contactId) => {
    const t = await setup()
    const res = await t.send('POST', '/', newDeal(contactId))
    expect(res).toEqual({ status: 400, body: { error: NOT_HERE } })
    expect(await t.count()).toBe(1)
  })

  test('a new deal with a contact here, or with none, is saved', async () => {
    const t = await setup()
    const withContact = await t.send('POST', '/', newDeal('c-locA'))
    expect(withContact.status).toBe(201)
    expect(withContact.body.opportunity.contact_id).toBe('c-locA')
    const without = await t.send('POST', '/', newDeal(null))
    expect(without.status).toBe(201)
    expect(without.body.opportunity.contact_id).toBeNull()
    expect(await t.count()).toBe(3)
  })

  test.each([
    ['in another location', 'c-locB'],
    ['that does not exist', 'c-missing'],
  ])('changing a deal to a contact %s is refused and the deal stays the same', async (_label, contactId) => {
    const t = await setup()
    const before = await t.deal()
    const res = await t.send('PATCH', '/o1', { contactId, name: 'Renamed' })
    expect(res).toEqual({ status: 400, body: { error: NOT_HERE } })
    expect(await t.deal()).toEqual(before)
  })

  test('changing a deal to a contact here, or clearing it, is saved', async () => {
    const t = await setup()
    await t.real.query("INSERT INTO contacts (id, location_id, name) VALUES ('c-locA2','locA','Another Person')")
    const moved = await t.send('PATCH', '/o1', { contactId: 'c-locA2' })
    expect(moved.status).toBe(200)
    expect((await t.deal())!.contact_id).toBe('c-locA2')
    const cleared = await t.send('PATCH', '/o1', { contactId: null })
    expect(cleared.status).toBe(200)
    expect((await t.deal())!.contact_id).toBeNull()
  })

  test('a contact deleted between the check and the save still refuses the change', async () => {
    const t = await setup()
    await t.real.query("INSERT INTO contacts (id, location_id, name) VALUES ('c-gone','locA','Leaving Person')")
    const before = await t.deal()
    t.setBefore({
      match: /UPDATE opportunities/,
      run: () => t.real.query("DELETE FROM contacts WHERE id='c-gone'"),
    })
    const res = await t.send('PATCH', '/o1', { contactId: 'c-gone' })
    expect(res).toEqual({ status: 400, body: { error: NOT_HERE } })
    expect(await t.deal()).toEqual(before)
  })

  test("a deal in another location is still not found, even with a contact that isn't here", async () => {
    const t = await setup()
    await t.real.query(
      `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, name)
       VALUES ('oB','locB','p-locB','s-locB','Their deal')`,
    )
    const before = await t.deal('oB')
    const res = await t.send('PATCH', '/oB', { contactId: 'c-locB' })
    expect(res.status).toBe(404)
    expect(await t.deal('oB')).toEqual(before)
  })

  test('the saved data refuses another location\'s contact, even without the route', async () => {
    const t = await setup()
    const repo = new OpportunitiesRepo(t.db, 'locA')
    const before = await t.deal()
    expect(await repo.update('o1', { contactId: 'c-locB' })).toBeUndefined()
    expect(await t.deal()).toEqual(before)
    expect(
      await repo.create({ pipelineId: 'p-locA', stageId: 's-locA', name: 'Sneaky', contactId: 'c-locB' }),
    ).toBeUndefined()
    expect(await t.count()).toBe(1)
  })
})

describe('rule 9: an empty change is refused and changes nothing', () => {
  test.each([
    ['no fields', {}],
    ['only fields the API does not know', { color: 'blue' }],
  ])('a change with %s is refused and the deal stays the same', async (_label, body) => {
    const t = await setup()
    const before = await t.deal()
    const res = await t.send('PATCH', '/o1', body)
    expect(res).toEqual({ status: 400, body: { error: NOTHING } })
    expect(await t.deal()).toEqual(before)
  })

  test('the saved data does not touch a deal for an empty change, even without the route', async () => {
    const t = await setup()
    const before = await t.deal()
    const repo = new OpportunitiesRepo(t.db, 'locA')
    expect(await repo.update('o1', {})).toMatchObject(before!)
    expect(await t.deal()).toEqual(before)
  })
})

describe('rule 10: a refusal the deal board can reach is a plain sentence', () => {
  test('moving a deal into a stage that no longer exists is refused in words and nothing changes', async () => {
    const t = await setup()
    const before = await t.deal()
    const res = await t.send('PATCH', '/o1', { stageId: 's-gone' })
    expect(res).toEqual({ status: 400, body: { error: STAGE_GONE } })
    expect(await t.deal()).toEqual(before)
  })

  test("moving a deal into another pipeline's stage is refused with the same sentence", async () => {
    const t = await setup()
    await t.real.query("INSERT INTO pipelines (id, location_id, name) VALUES ('p-other','locA','Other')")
    await t.real.query(
      "INSERT INTO pipeline_stages (id, location_id, pipeline_id, name) VALUES ('s-other','locA','p-other','Elsewhere')",
    )
    const before = await t.deal()
    const res = await t.send('PATCH', '/o1', { stageId: 's-other' })
    expect(res).toEqual({ status: 400, body: { error: STAGE_GONE } })
    expect(await t.deal()).toEqual(before)
  })

  test('adding a deal to a stage that no longer exists is refused in words and nothing is saved', async () => {
    const t = await setup()
    const res = await t.send('POST', '/', { pipelineId: 'p-locA', stageId: 's-gone', name: 'New deal' })
    expect(res).toEqual({ status: 400, body: { error: STAGE_GONE } })
    expect(await t.count()).toBe(1)
  })
})

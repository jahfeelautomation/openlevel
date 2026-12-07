import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { expect, test } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { CallsRepo } from '../repos/calls-repo'

// A finished call is on its contact's timeline once (workflows/call-history/CONTEXT.md). Real SQL.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const l of ['locA', 'locB']) await db.query("INSERT INTO locations (id,name,slug) VALUES ($1,$1,$1)", [l])
  await db.query("INSERT INTO contacts (id,location_id,name,phones) VALUES ('cA','locA','Dana',ARRAY['+15550100111']),('cB','locB','Other',ARRAY['+15550100111'])")
  return { db, repo: new CallsRepo(db, 'locA') }
}
const inbound = (over = {}) => ({ provider: 'twilio', externalId: 'CA1', direction: 'inbound' as const, status: 'ringing', fromNumber: '(555) 010-0111', toNumber: '+15550100999', ...over })
const events = (db: Database) => db.query<{ contact_id: string; payload: Record<string, unknown>; location_id: string }>("SELECT * FROM timeline_events WHERE type='call'")

test('an inbound call from a known number is linked to that contact, in this location only', async () => {
  const { repo } = await setup()
  const { call } = await repo.upsertExternal(inbound())
  expect(call.contact_id).toBe('cA')
})

test('an outbound call is linked by the number it dialled', async () => {
  const { repo } = await setup()
  const { call } = await repo.upsertExternal(inbound({ direction: 'outbound', fromNumber: '+15550100999', toNumber: '+15550100111' }))
  expect(call.contact_id).toBe('cA')
})

test('a call from an unknown number has no contact and adds no history', async () => {
  const { repo, db } = await setup()
  const { call } = await repo.upsertExternal(inbound({ fromNumber: '+15559990000', status: 'completed' }))
  expect(call.contact_id).toBeNull()
  expect(await repo.recordHistory(call.id)).toBe(false)
  expect(await events(db)).toHaveLength(0)
})

test('nothing is added while a call is still ringing or in progress', async () => {
  const { repo, db } = await setup()
  const { call } = await repo.upsertExternal(inbound())
  expect(await repo.recordHistory(call.id)).toBe(false)
  await repo.upsertExternal(inbound({ status: 'in-progress' }))
  expect(await repo.recordHistory(call.id)).toBe(false)
  expect(await events(db)).toHaveLength(0)
})

test('a finished call adds one timeline row, and a repeated or racing delivery adds none', async () => {
  const { repo, db } = await setup()
  const { call } = await repo.upsertExternal(inbound())
  await repo.upsertExternal(inbound({ status: 'completed', durationSeconds: 125 }))
  const results = await Promise.all([repo.recordHistory(call.id), repo.recordHistory(call.id), repo.recordHistory(call.id)])
  expect(results.filter(Boolean)).toHaveLength(1)
  await repo.recordHistory(call.id)
  const rows = await events(db)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ contact_id: 'cA', location_id: 'locA' })
  expect(rows[0]!.payload).toMatchObject({ direction: 'inbound', status: 'completed', duration_seconds: 125, recorded: false })
})

test('a late ringing delivery cannot undo a finished call, and the history keeps the finished facts', async () => {
  const { repo, db } = await setup()
  const { call } = await repo.upsertExternal(inbound({ status: 'no-answer' }))
  await repo.recordHistory(call.id)
  await repo.upsertExternal(inbound({ status: 'ringing' }))
  expect((await events(db))[0]!.payload).toMatchObject({ status: 'no-answer' })
})

test('the second location with the same number never gets the call', async () => {
  const { db } = await setup()
  const b = new CallsRepo(db, 'locB')
  const { call } = await b.upsertExternal(inbound({ externalId: 'CB1', status: 'completed' }))
  expect(call.contact_id).toBe('cB')
  await b.recordHistory(call.id)
  expect((await events(db)).map((e) => e.location_id)).toEqual(['locB'])
})

test('a call that ends before its length and summary arrive keeps one row, which then gains them', async () => {
  const { repo, db } = await setup()
  const { call } = await repo.upsertExternal(inbound({ provider: 'vapi', externalId: 'V1', status: 'completed' }))
  expect(await repo.recordHistory(call.id)).toBe(true)
  await repo.upsertExternal(inbound({ provider: 'vapi', externalId: 'V1', status: 'completed', durationSeconds: 80, summary: 'Asked about pricing' }))
  expect(await repo.recordHistory(call.id)).toBe(false)
  const rows = await events(db)
  expect(rows).toHaveLength(1)
  expect(rows[0]!.payload).toMatchObject({ duration_seconds: 80, summary: 'Asked about pricing' })
})

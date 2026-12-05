import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { expect, test } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// The appointment list carries the booked person's name, so Today's "Coming up" row can say who it is
// (workflows/design/CONTEXT.md rule 6). Real SQL and routes.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  for (const loc of ['loc_a', 'loc_b']) {
    await db.query("INSERT INTO locations (id, name, slug, settings) VALUES ($1,$1,$1,'{}')", [loc])
    await db.query("INSERT INTO calendars (id, location_id, name) VALUES ($1,$2,'Main')", [`cal_${loc}`, loc])
  }
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_zoe','zoe@example.test','Zoe Park','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe','loc_a')")
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false } as never)
  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op_zoe' }, SECRET)}`
  const list = async (loc: string) => {
    const from = '2030-01-01T00:00:00Z'
    const to = '2030-01-08T00:00:00Z'
    const res = await app.request(`/api/loc/${loc}/calendars/appointments?from=${from}&to=${to}`, { headers: { cookie } })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const book = (id: string, loc: string, contactId: string | null, startsAt: string) =>
    db.query(
      `INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at)
       VALUES ($1,$2,$3,$4,'Walkthrough',$5::timestamptz,$5::timestamptz + interval '30 minutes')`,
      [id, loc, `cal_${loc}`, contactId, startsAt],
    )
  return { db, list, book }
}

test('each appointment carries the booked contact name; no contact gives null', async () => {
  const t = await setup()
  await t.db.query("INSERT INTO contacts (id, location_id, name) VALUES ('ct_riley','loc_a','Riley Stone')")
  await t.book('ap_1', 'loc_a', 'ct_riley', '2030-01-02T15:00:00Z')
  await t.book('ap_2', 'loc_a', null, '2030-01-03T15:00:00Z')

  const r = await t.list('loc_a')
  expect(r.status).toBe(200)
  expect(r.json.appointments.map((a: any) => [a.id, a.contact_name])).toEqual([
    ['ap_1', 'Riley Stone'],
    ['ap_2', null],
  ])
})

test('an archived contact still shows by name', async () => {
  const t = await setup()
  await t.db.query("INSERT INTO contacts (id, location_id, name, archived_at) VALUES ('ct_old','loc_a','Sam Old', now())")
  await t.book('ap_1', 'loc_a', 'ct_old', '2030-01-02T15:00:00Z')
  expect((await t.list('loc_a')).json.appointments[0].contact_name).toBe('Sam Old')
})

test("another location's appointments and names never show", async () => {
  const t = await setup()
  await t.db.query("INSERT INTO contacts (id, location_id, name) VALUES ('ct_b','loc_b','Other Person')")
  await t.book('ap_b', 'loc_b', 'ct_b', '2030-01-02T15:00:00Z')
  expect((await t.list('loc_a')).json.appointments).toEqual([])
  expect((await t.list('loc_b')).status).toBe(403)
})

test('a contact id from another location never lends its name', async () => {
  const t = await setup()
  // Not possible through the routes (they check the contact's location), but the join must not trust it.
  await t.db.query("INSERT INTO contacts (id, location_id, name) VALUES ('ct_b','loc_b','Other Person')")
  await t.book('ap_1', 'loc_a', 'ct_b', '2030-01-02T15:00:00Z')
  expect((await t.list('loc_a')).json.appointments[0].contact_name).toBeNull()
})

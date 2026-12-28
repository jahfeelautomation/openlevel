import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, expect, test } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// A phone's alert address, saved at sign-in and removed at sign-out. Real SQL and the full app.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
// Expo addresses contain brackets, which do not travel well in a web address.
const PHONE = 'ExponentPushToken[abc123]'

let db: PgliteDatabase
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_zoe','zoe@example.test','Zoe','owner','x'), ('op_al','al@example.test','Al','member','x')`,
  )
  app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
})

const call = (method: string, path: string, body?: unknown, who?: string) =>
  app.request(`/api/push-tokens${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(who ? { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const saved = () => db.query<{ operator_id: string; token: string }>('SELECT operator_id, token FROM push_tokens')

test('removing a phone by its address takes it off the signed-in person', async () => {
  await call('POST', '', { token: PHONE, platform: 'ios' }, 'op_zoe')
  const res = await call('DELETE', `/${encodeURIComponent(PHONE)}`, undefined, 'op_zoe')
  expect(res.status).toBe(200)
  expect(await saved()).toEqual([])
})

test('removing a phone needs sign-in', async () => {
  await call('POST', '', { token: PHONE, platform: 'ios' }, 'op_zoe')
  expect((await call('DELETE', `/${encodeURIComponent(PHONE)}`)).status).toBe(401)
  expect((await call('POST', '/remove', { token: PHONE })).status).toBe(401)
  expect(await saved()).toHaveLength(1)
})

test('the app removes its phone with the address in the body', async () => {
  await call('POST', '', { token: PHONE, platform: 'ios' }, 'op_zoe')
  const res = await call('POST', '/remove', { token: PHONE }, 'op_zoe')
  expect(res.status).toBe(200)
  expect(await saved()).toEqual([])
})

test("a person cannot remove someone else's phone", async () => {
  await call('POST', '', { token: PHONE, platform: 'ios' }, 'op_zoe')
  await call('POST', '/remove', { token: PHONE }, 'op_al')
  expect(await saved()).toEqual([{ operator_id: 'op_zoe', token: PHONE }])
})

const choices = () => db.query<{ settings: unknown }>("SELECT settings FROM notification_settings WHERE operator_id = 'op_zoe'")

test('signing a phone up saves its clock and leaves the other alert choices alone', async () => {
  await db.query("INSERT INTO notification_settings (operator_id, settings) VALUES ('op_zoe', $1)", [JSON.stringify({ onlyMine: true, timezone: 'America/New_York' })])
  const res = await call('POST', '', { token: PHONE, platform: 'ios', timezone: 'America/Los_Angeles' }, 'op_zoe')
  expect(res.status).toBe(200)
  expect(await choices()).toEqual([{ settings: { onlyMine: true, timezone: 'America/Los_Angeles' } }])
})

test('a first phone saves its clock too', async () => {
  await call('POST', '', { token: PHONE, platform: 'ios', timezone: 'America/Los_Angeles' }, 'op_zoe')
  expect(await choices()).toEqual([{ settings: { timezone: 'America/Los_Angeles' } }])
})

test('a clock we do not know is ignored and the phone is still signed up', async () => {
  const res = await call('POST', '', { token: PHONE, platform: 'ios', timezone: 'Mars/Base' }, 'op_zoe')
  expect(res.status).toBe(200)
  expect(await saved()).toHaveLength(1)
  expect(await choices()).toEqual([])
})

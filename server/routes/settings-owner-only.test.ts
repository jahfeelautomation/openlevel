import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// Only an owner can remove the person who approves the assistant's replies, or change who sends in the business's
// name. Real SQL on in-process Postgres; every network call throws; every address and number is made up.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests')))
})
afterEach(() => vi.unstubAllGlobals())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug, settings) VALUES ('locA', 'Lighthouse Realty', 'locA', '{}')")
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_owner', 'owner@example.test', 'Olive Owner', 'owner', 'x'),
       ('op_member', 'member@example.test', 'Max Member', 'member', 'x'),
       ('op_agent', 'agent@example.test', 'Agents', 'agent', 'x')`,
  )
  await db.query(
    "INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_owner', 'locA'), ('op_member', 'locA'), ('op_agent', 'locA')",
  )
  const app = createApp({ db, sessionSecret: 's', webhookSecret: 'h', secure: false } as never)
  const call = (op: string, method: string, path: string, body?: unknown) =>
    app.request(`/api/loc/locA/settings/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: op }, 's')}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  return { call }
}

test('only an owner can let the assistant reply by itself; anyone can turn it back, and saving unchanged is fine', async () => {
  const { call } = await setup()
  for (const op of ['op_member', 'op_agent']) {
    const refused = await call(op, 'PATCH', 'agent', { replyMode: 'autonomous', persona: 'Friendly' })
    expect(refused.status).toBe(403)
    expect((await refused.json()).error).toMatch(/Only an owner/)
  }
  expect((await (await call('op_owner', 'GET', 'agent')).json()).replyMode).toBe('approve-first')
  // Other assistant settings stay open to the team.
  expect((await call('op_member', 'PATCH', 'agent', { replyMode: 'approve-first', persona: 'Friendly' })).status).toBe(200)

  expect((await call('op_owner', 'PATCH', 'agent', { replyMode: 'autonomous' })).status).toBe(200)
  // The page sends the whole form, so a member saving it with the owner's choice unchanged is not refused.
  expect((await call('op_member', 'PATCH', 'agent', { replyMode: 'autonomous', persona: 'Warm' })).status).toBe(200)
  // Anyone can put the person back in charge.
  expect((await call('op_agent', 'PATCH', 'agent', { replyMode: 'approve-first' })).status).toBe(200)
  expect((await (await call('op_owner', 'GET', 'agent')).json()).replyMode).toBe('approve-first')
})

test('only an owner can change the sending service or the number and address texts and emails come from', async () => {
  const { call } = await setup()
  for (const change of [{ smsProvider: 'twilio' }, { emailProvider: 'brevo' }, { fromEmail: 'x@example.test' }, { smsFrom: '+15550100111' }]) {
    expect((await call('op_member', 'PATCH', 'sending', change)).status).toBe(403)
  }
  const view = await (await call('op_owner', 'GET', 'sending')).json()
  expect(view).toMatchObject({ emailProvider: 'none', smsProvider: 'none', fromEmail: null, smsFrom: null })

  // The rest of the page stays open to the team, and saving it unchanged is never refused.
  expect((await call('op_member', 'PATCH', 'sending', { fromName: 'Lighthouse', emailProvider: 'none', smsFrom: '' })).status).toBe(200)

  expect((await call('op_owner', 'PATCH', 'sending', { emailProvider: 'brevo', fromEmail: 'hello@example.test' })).status).toBe(200)
  expect((await call('op_member', 'PATCH', 'sending', { emailProvider: 'brevo', fromEmail: 'hello@example.test', fromName: 'LH' })).status).toBe(200)
  expect((await call('op_member', 'PATCH', 'sending', { emailProvider: 'none' })).status).toBe(403)
  expect((await (await call('op_owner', 'GET', 'sending')).json()).emailProvider).toBe('brevo')
})

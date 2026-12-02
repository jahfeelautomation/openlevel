import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'

// The unsubscribe link in campaign emails (workflows/opt-outs/CONTEXT.md). Real SQL, routes and the real
// Brevo adapter. Only the network is a stand-in, so nothing can really be sent.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-session'
const LOC = 'loc_test'
const OTHER = 'loc_other'

interface Sent {
  to: string
  text: string
  headers: Record<string, string> | undefined
}
const sent: Sent[] = []

beforeEach(() => {
  vi.stubEnv('TEST_BREVO_API_KEY', 'stub')
  vi.stubEnv('TEST_TWILIO_ACCOUNT_SID', 'stub')
  vi.stubEnv('TEST_TWILIO_AUTH_TOKEN', 'stub')
  sent.length = 0
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const raw = String(init.body)
    if (raw.startsWith('{')) {
      const body = JSON.parse(raw)
      sent.push({ to: body.to[0].email, text: body.textContent, headers: body.headers })
    } else {
      const form = new URLSearchParams(raw)
      sent.push({ to: form.get('To') ?? '', text: form.get('Body') ?? '', headers: undefined })
    }
    return new Response(JSON.stringify({ messageId: `m${sent.length}` }), { status: 201 })
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  const sending = { emailProvider: 'brevo', fromEmail: 'from@example.test', smsProvider: 'twilio', smsFrom: '+15550100' }
  for (const id of [LOC, OTHER]) {
    await db.query('INSERT INTO locations (id, name, slug, settings) VALUES ($1,$2,$3,$4)', [
      id, id === LOC ? 'Acme Homes' : 'Other', id === LOC ? 'test' : 'other', JSON.stringify({ sending }),
    ])
  }
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_zoe','zoe@example.test','Zoe Park','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_zoe',$1), ('op_zoe',$2)", [LOC, OTHER])
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, sendTimeoutMs: 50 })
  const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op_zoe' }, SECRET)}`
  const call = async (method: string, path: string, body?: unknown, loc = LOC) => {
    const res = await app.request(`https://crm.example.test/api/loc/${loc}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const visit = async (url: string, method = 'GET', body?: string) => {
    const res = await app.request(url, {
      method,
      headers: body ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
      body,
    })
    return { status: res.status, html: await res.text() }
  }
  const contact = async (name: string, email: string, loc = LOC) => {
    const id = (await call('POST', 'contacts', { name, email }, loc)).json.contact.id as string
    await call('POST', `contacts/${id}/tags`, { tag: 'news' }, loc)
    return id
  }
  const campaign = async (loc = LOC, channel = 'email') => {
    const id = (await call('POST', 'campaigns', { name: 'News', channel, subject: 'News', body: 'Hello {{first_name}}', audienceTag: 'news' }, loc)).json.campaign.id
    return call('POST', `campaigns/${id}/send`, undefined, loc)
  }
  const linkIn = (to: string) => {
    const m = sent.find((s) => s.to === to)?.text.match(/https:\/\/\S+/)
    return m?.[0] ?? ''
  }
  const optOuts = async (id: string, loc = LOC) => (await call('GET', `contacts/${id}`, undefined, loc)).json.opt_outs
  return { db, call, visit, contact, campaign, linkIn, optOuts }
}

test('every campaign email ends with its own unsubscribe link and carries one-click unsubscribe headers', async () => {
  const t = await setup()
  await t.contact('Ann One', 'ann@example.test')
  await t.contact('Bo Two', 'bo@example.test')
  expect((await t.campaign()).status).toBe(200)
  expect(sent).toHaveLength(2)
  const [a, b] = [t.linkIn('ann@example.test'), t.linkIn('bo@example.test')]
  expect(a).toMatch(new RegExp(`^https://crm\\.example\\.test/api/public/unsubscribe/${LOC}/[A-Za-z0-9_-]{21}$`))
  expect(b).not.toBe(a)
  const ann = sent.find((s) => s.to === 'ann@example.test')!
  expect(ann.text).toContain('Hello Ann')
  expect(ann.text).toContain(`To stop getting these emails from Acme Homes, open this link: ${a}`)
  expect(ann.headers).toEqual({ 'List-Unsubscribe': `<${a}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' })
})

test('opening the link only asks; nothing changes until the person presses the button', async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  await t.campaign()
  const page = await t.visit(t.linkIn('ann@example.test'))
  expect(page.status).toBe(200)
  expect(page.html).toContain('Stop emails from Acme Homes?')
  expect(page.html).toContain('ann@example.test')
  expect(page.html).toContain('<form method="post"')
  expect(await t.optOuts(ann)).toEqual([])
})

test('pressing the button, or a mail app one-click, opts that email out, by the customer', async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  const bo = await t.contact('Bo Two', 'bo@example.test')
  await t.campaign()
  const done = await t.visit(t.linkIn('ann@example.test'), 'POST', '')
  expect(done.status).toBe(200)
  expect(done.html).toContain('You will not get more marketing emails from Acme Homes')
  expect(await t.optOuts(ann)).toEqual([expect.objectContaining({ channel: 'email', address: 'ann@example.test', source: 'link' })])
  await t.visit(t.linkIn('bo@example.test'), 'POST', 'List-Unsubscribe=One-Click')
  expect(await t.optOuts(bo)).toEqual([expect.objectContaining({ source: 'link' })])
  const rows = (await t.call('GET', `contacts/${ann}`)).json.timeline.filter((r: { type: string }) => r.type === 'opted_out')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ actor_type: 'contact', payload: { channel: 'email', source: 'link' } })
})

test('using the link twice opts out once, and the next campaign skips that email', async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  await t.contact('Bo Two', 'bo@example.test')
  await t.campaign()
  const link = t.linkIn('ann@example.test')
  await t.visit(link, 'POST', '')
  const again = await t.visit(link, 'POST', '')
  expect(again.status).toBe(200)
  expect((await t.call('GET', `contacts/${ann}`)).json.timeline.filter((r: { type: string }) => r.type === 'opted_out')).toHaveLength(1)
  sent.length = 0
  await t.campaign()
  expect(sent.map((s) => s.to)).toEqual(['bo@example.test'])
})

test('a person cannot undo an unsubscribe the customer made', async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  await t.campaign()
  await t.visit(t.linkIn('ann@example.test'), 'POST', '')
  const undo = await t.call('DELETE', `contacts/${ann}/opt-outs/email`)
  expect(undo).toMatchObject({ status: 409, json: { error: 'Only the customer can opt back in.' } })
})

test('a made-up link, or one with another location in it, shows not found and changes nothing', async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  await t.campaign()
  const real = t.linkIn('ann@example.test')
  const token = real.split('/').at(-1)!
  for (const url of [
    `https://crm.example.test/api/public/unsubscribe/${LOC}/${'x'.repeat(21)}`,
    `https://crm.example.test/api/public/unsubscribe/${OTHER}/${token}`,
  ]) {
    expect((await t.visit(url)).status).toBe(404)
    expect((await t.visit(url, 'POST', '')).status).toBe(404)
  }
  expect(await t.optOuts(ann)).toEqual([])
})

test('a text campaign gets no email unsubscribe link', async () => {
  const t = await setup()
  const id = (await t.call('POST', 'contacts', { name: 'Ann One', phone: '+15550100222' })).json.contact.id
  await t.call('POST', `contacts/${id}/tags`, { tag: 'news' })
  expect((await t.campaign(LOC, 'sms')).status).toBe(200)
  expect(sent).toEqual([{ to: '+15550100222', text: 'Hello Ann', headers: undefined }])
})

test("an unsubscribe takes over an opt-out a person made, so the person can no longer undo it", async () => {
  const t = await setup()
  const ann = await t.contact('Ann One', 'ann@example.test')
  await t.campaign()
  await t.call('POST', `contacts/${ann}/opt-outs`, { channel: 'email' })
  await t.visit(t.linkIn('ann@example.test'), 'POST', '')
  expect(await t.optOuts(ann)).toEqual([expect.objectContaining({ source: 'link' })])
  expect((await t.call('DELETE', `contacts/${ann}/opt-outs/email`)).status).toBe(409)
})

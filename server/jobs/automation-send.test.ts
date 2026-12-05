import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { ProviderError } from '../lib/provider-call'
import { createSession } from '../lib/session'
import type { EmailMessage, SmsMessage } from '../lib/sending/provider'
import { SESSION_COOKIE } from '../middleware/auth'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { publicUnsubscribeRoute } from '../routes/public-unsubscribe'
import { previewWorkflow, resumeDueRuns, runWorkflow } from './workflow-runner'

// Automation texts and emails that really send (workflows/automation-send/CONTEXT.md).
// Fakes only: the providers are stand-ins that record calls, every network call throws, and every number and
// address is made up (555-01xx numbers, example.test addresses). Real SQL on in-process Postgres.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const PHONE = '+15550100111'
const PHONE_2 = '+15550100122'
const EMAIL = 'riley@example.test'
const ORIGIN = 'https://app.example.test'
// 11am in Arizona (UTC-7 all year), inside texting hours.
const DAYTIME = new Date('2026-06-01T18:00:00Z')

beforeEach(() => {
  // Nothing in these tests may reach a network.
  vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests')))
})
afterEach(() => vi.unstubAllGlobals())

type Behaviour = 'ok' | 'refuse' | 'hang'

async function setup(steps: WorkflowActionInput[], opts: { state?: string | null; tags?: string[] } = {}) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  for (const loc of ['locA', 'locB']) {
    await db.query('INSERT INTO locations (id, name, slug, settings) VALUES ($1, $2, $1, $3)', [
      loc,
      loc === 'locA' ? 'Lighthouse Realty' : 'Other Business',
      JSON.stringify({ sending: { postalAddress: '1 Example Way, Phoenix, AZ 85001' } }),
    ])
  }
  await db.query(
    `INSERT INTO contacts (id, location_id, name, first_name, phones, emails, tags, state)
     VALUES ('c1', 'locA', 'Riley Stone', 'Riley', $1, $2, $3, $4)`,
    [[PHONE, PHONE_2], [EMAIL], opts.tags ?? [], opts.state === undefined ? 'AZ' : opts.state],
  )
  const workflow = await new WorkflowsRepo(db, 'locA').create({ name: 'Welcome', triggerType: 'contact_created' })
  await new WorkflowActionsRepo(db, 'locA').replaceAll(workflow.id, steps)

  const behaviour: { sms: Behaviour; email: Behaviour } = { sms: 'ok', email: 'ok' }
  const texts: SmsMessage[] = []
  const emails: EmailMessage[] = []
  const act = async (b: Behaviour, signal?: AbortSignal) => {
    if (b === 'refuse') throw new ProviderError('fake', 400)
    if (b === 'hang') await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  const resolveSms = vi.fn(async () => ({
    ok: true as const,
    sender: {
      name: 'fake-sms',
      sendSms: async (m: SmsMessage) => {
        texts.push(m)
        await act(behaviour.sms, m.signal)
        return { externalId: `sms-${texts.length}`, provider: 'fake-sms' }
      },
    },
  }))
  const resolveEmail = vi.fn(async () => ({
    ok: true as const,
    sender: {
      name: 'fake-email',
      sendEmail: async (m: EmailMessage) => {
        emails.push(m)
        await act(behaviour.email, m.signal)
        return { externalId: `email-${emails.length}`, provider: 'fake-email' }
      },
    },
  }))

  let clock = DAYTIME
  const deps = (database: Database = db) => ({
    db: database, now: () => clock, resolveSms, resolveEmail, publicOrigin: ORIGIN, sendTimeoutMs: 50,
  })
  const run = (database?: Database) =>
    runWorkflow(deps(database), { locationId: 'locA', workflowId: workflow.id, contactId: 'c1', triggerType: 'contact_created' })
  const resume = (at: Date, database?: Database) => {
    clock = at
    return resumeDueRuns(deps(database))
  }
  const sending = (loc: string, on: boolean) =>
    db.query(
      `UPDATE locations SET settings = jsonb_set(settings, '{automationSending}', $2::jsonb, true) WHERE id = $1`,
      [loc, JSON.stringify({ on })],
    )
  const sends = () => db.query<{ id: string; channel: string; status: string; address: string; body: string }>('SELECT id, channel, status, address, body FROM automation_sends ORDER BY position')
  const timeline = () =>
    db.query<{ payload: { status: string; channel: string; sendId?: string } }>(
      "SELECT payload FROM timeline_events WHERE type = 'automation_action' ORDER BY occurred_at, id",
    )
  const runRow = async () =>
    (await db.query<{ status: string; resume_at: string | null; steps: { detail: string; status: string }[] }>(
      'SELECT status, resume_at, steps FROM workflow_runs',
    ))[0]!
  return { pg, db, workflowId: workflow.id, behaviour, texts, emails, run, resume, sending, sends, timeline, runRow, deps }
}

const BOTH: WorkflowActionInput[] = [
  { type: 'send_sms', config: { body: 'Hi {{first_name}}, thanks for signing up.' } },
  { type: 'send_email', config: { subject: 'Welcome, {{first_name}}', body: 'Glad you are here, {{first_name}}.' } },
]

test('off by default: with providers connected, steps are only logged, as before', async () => {
  const t = await setup(BOTH)
  await t.run()
  expect(t.texts).toEqual([])
  expect(t.emails).toEqual([])
  expect(await t.sends()).toEqual([])
  expect((await t.timeline()).map((r) => r.payload.status)).toEqual(['logged', 'logged'])
  expect((await t.runRow()).steps.map((s) => s.detail)).toEqual([
    'SMS logged: "Hi Riley, thanks for signing up."',
    'Email logged: "Glad you are here, Riley."',
  ])
})

test('on: each step sends once, the email carries the postal address and its own unsubscribe link', async () => {
  const t = await setup(BOTH)
  await t.sending('locA', true)
  await t.run()

  expect(t.texts.map((m) => [m.to, m.body])).toEqual([[PHONE, 'Hi Riley, thanks for signing up.']])
  expect(t.emails).toHaveLength(1)
  const [send1, send2] = await t.sends()
  const link = `${ORIGIN}/api/public/unsubscribe/locA/${send2!.id}`
  expect(t.emails[0]).toMatchObject({
    to: EMAIL,
    subject: 'Welcome, Riley',
    text: `Glad you are here, Riley.\n\nLighthouse Realty\n1 Example Way, Phoenix, AZ 85001\nTo stop getting these emails from Lighthouse Realty, open this link: ${link}`,
    headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  })
  expect([send1!.status, send2!.status]).toEqual(['sent', 'sent'])
  expect((await t.timeline()).map((r) => [r.payload.status, r.payload.sendId])).toEqual([
    ['sent', send1!.id],
    ['sent', send2!.id],
  ])
  expect((await t.runRow()).status).toBe('completed')

  // Another pass of the sweeper sends nothing more.
  await t.resume(new Date('2026-06-02T18:00:00Z'))
  expect([t.texts.length, t.emails.length]).toEqual([1, 1])
})

test('a run that stops after the provider call is never sent again; the send is marked uncertain', async () => {
  const t = await setup(BOTH.slice(0, 1))
  await t.sending('locA', true)
  // The database fails right after the provider call, when the result is saved.
  let broken = true
  const flaky: Database = {
    query: (sql, params) =>
      broken && /UPDATE automation_sends/.test(sql) ? Promise.reject(new Error('database went away')) : t.db.query(sql, params),
  }
  await t.run(flaky)
  expect(t.texts).toHaveLength(1)
  expect((await t.sends())[0]!.status).toBe('sending')

  broken = false
  await t.resume(new Date('2026-06-01T19:00:00Z'))
  expect(t.texts).toHaveLength(1)
  expect((await t.sends())[0]!.status).toBe('uncertain')
  const row = await t.runRow()
  expect(row.status).toBe('completed')
  expect(row.steps.at(-1)!.detail).toBe('Text may have gone out, but it was not confirmed, so it is never sent again')
  expect((await t.timeline()).map((r) => r.payload.status)).toEqual(['uncertain'])
})

test('a send saved before sending was turned off is still recorded as that send, never as logged only', async () => {
  const t = await setup(BOTH.slice(0, 1))
  await t.sending('locA', true)
  let broken = true
  const flaky: Database = {
    query: (sql, params) =>
      broken && /UPDATE automation_sends/.test(sql) ? Promise.reject(new Error('database went away')) : t.db.query(sql, params),
  }
  await t.run(flaky)
  expect(t.texts).toHaveLength(1)

  broken = false
  await t.sending('locA', false)
  await t.resume(new Date('2026-06-01T19:00:00Z'))
  expect(t.texts).toHaveLength(1)
  expect((await t.sends())[0]!.status).toBe('uncertain')
  expect((await t.timeline()).map((r) => r.payload.status)).toEqual(['uncertain'])
})

test('a provider that never answers is uncertain and never retried; a refusal is failed and the run goes on', async () => {
  const t = await setup(BOTH)
  await t.sending('locA', true)
  t.behaviour.sms = 'hang'
  t.behaviour.email = 'refuse'
  await t.run()
  expect((await t.sends()).map((s) => s.status)).toEqual(['uncertain', 'failed'])
  expect((await t.runRow()).steps.map((s) => s.detail)).toEqual([
    'Text may have gone out, but it was not confirmed, so it is never sent again',
    'Email not sent: the provider refused it (400)',
  ])
  await t.resume(new Date('2026-06-03T18:00:00Z'))
  expect([t.texts.length, t.emails.length]).toEqual([1, 1])
})

test('a STOP on any of the contact’s numbers blocks the text; the email still goes', async () => {
  const t = await setup(BOTH)
  await t.sending('locA', true)
  await t.db.query("INSERT INTO opt_outs (location_id, channel, address, source) VALUES ('locA', 'sms', $1, 'keyword')", [PHONE_2])
  await t.run()
  expect(t.texts).toEqual([])
  expect(t.emails).toHaveLength(1)
  expect((await t.runRow()).steps[0]!).toMatchObject({ status: 'skipped', detail: 'Text not sent: they texted STOP' })
})

test('an unsubscribed email address blocks the email', async () => {
  const t = await setup(BOTH)
  await t.sending('locA', true)
  await t.db.query("INSERT INTO opt_outs (location_id, channel, address, source) VALUES ('locA', 'email', $1, 'link')", [EMAIL])
  await t.run()
  expect(t.texts).toHaveLength(1)
  expect(t.emails).toEqual([])
  expect((await t.runRow()).steps[1]!.detail).toBe('Email not sent: they unsubscribed')
})

test('a "dnd" or "unsubscribed" tag blocks every send', async () => {
  const t = await setup(BOTH, { tags: ['DND'] })
  await t.sending('locA', true)
  await t.run()
  expect([t.texts.length, t.emails.length]).toEqual([0, 0])
  expect((await t.runRow()).steps.map((s) => s.detail)).toEqual([
    'Text not sent: the contact is tagged "dnd"',
    'Email not sent: the contact is tagged "dnd"',
  ])
})

test('outside texting hours the text waits, then goes once at 8am where the contact is', async () => {
  const t = await setup(BOTH.slice(0, 1))
  await t.sending('locA', true)
  await t.resume(new Date('2026-06-01T06:00:00Z')) // sets the clock: 11pm in Arizona
  await t.run()
  expect(t.texts).toEqual([])
  expect(await t.sends()).toEqual([])
  const waiting = await t.runRow()
  expect(waiting.status).toBe('waiting')
  expect(new Date(waiting.resume_at!).toISOString()).toBe('2026-06-01T15:00:00.000Z') // 8am Arizona

  await t.resume(new Date('2026-06-01T14:59:00Z'))
  expect(t.texts).toEqual([])
  await t.resume(new Date('2026-06-01T15:00:00Z'))
  expect(t.texts).toHaveLength(1)
  await t.resume(new Date('2026-06-02T15:00:00Z'))
  expect(t.texts).toHaveLength(1)
})

test('a contact with no state gets no automation text, because texting hours cannot be checked', async () => {
  const t = await setup(BOTH.slice(0, 1), { state: null })
  await t.sending('locA', true)
  await t.run()
  expect(t.texts).toEqual([])
  expect((await t.runRow()).steps[0]!.detail).toBe(
    "Text not sent: the contact has no US state, so texting hours (8am to 9pm where they are) can't be checked",
  )
})

test('turning sending off stops the next send of a run already going', async () => {
  const t = await setup([BOTH[0]!, { type: 'wait', config: { days: 1 } }, BOTH[0]!])
  await t.sending('locA', true)
  await t.run()
  expect(t.texts).toHaveLength(1)
  await t.sending('locA', false)
  await t.resume(new Date('2026-06-02T18:30:00Z'))
  expect(t.texts).toHaveLength(1)
  expect((await t.timeline()).map((r) => r.payload.status)).toEqual(['sent', 'logged'])
})

test("another location's switch has no effect here", async () => {
  const t = await setup(BOTH)
  await t.sending('locB', true)
  await t.run()
  expect([t.texts.length, t.emails.length]).toEqual([0, 0])
})

test("an automation email's unsubscribe link opts that address out, and the next email is not sent", async () => {
  const t = await setup([BOTH[1]!, { type: 'wait', config: { days: 1 } }, BOTH[1]!])
  await t.sending('locA', true)
  await t.run()
  const [send] = await t.sends()
  const app = new Hono<AppEnv>()
  app.route('/', publicUnsubscribeRoute({ db: t.db }))
  expect((await app.request(`/locB/${send!.id}`)).status).toBe(404) // only from the location it was sent from
  expect((await app.request(`/locA/${send!.id}`)).status).toBe(200) // opening it only asks
  expect(await t.db.query('SELECT 1 FROM opt_outs')).toEqual([])
  expect((await app.request(`/locA/${send!.id}`, { method: 'POST' })).status).toBe(200)
  expect(await t.db.query("SELECT address, source FROM opt_outs WHERE channel = 'email'")).toEqual([{ address: EMAIL, source: 'link' }])

  await t.resume(new Date('2026-06-02T18:30:00Z'))
  expect(t.emails).toHaveLength(1)
  expect((await t.runRow()).steps.at(-1)!.detail).toBe('Email not sent: they unsubscribed')
})

test('the dry run says what would really be sent when sending is on, and still changes nothing', async () => {
  const t = await setup(BOTH)
  await t.sending('locA', true)
  const contact = (await t.db.query<any>("SELECT * FROM contacts WHERE id = 'c1'"))[0]
  const steps = await previewWorkflow(t.db, { locationId: 'locA', workflowId: t.workflowId, contact }, t.deps())
  expect(steps.map((s) => [s.outcome, s.detail])).toEqual([
    ['run', expect.stringMatching(/^Would send this text/)],
    ['run', 'Would send this email'],
  ])
  expect(steps[1]!.message?.body).toContain('1 Example Way, Phoenix, AZ 85001')
  expect([t.texts.length, t.emails.length]).toEqual([0, 0])
  expect(await t.sends()).toEqual([])
})

test('only an owner can turn automation sending on or off, and it is recorded', async () => {
  const t = await setup(BOTH)
  await t.db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_owner', 'owner@example.test', 'Olive Owner', 'owner', 'x'), ('op_agent', 'agent@example.test', 'Agents', 'agent', 'x')`,
  )
  await t.db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_owner', 'locA'), ('op_agent', 'locA')")
  const app = createApp({ db: t.db, sessionSecret: 's', webhookSecret: 'h', secure: false } as never)
  const call = (op: string, method: string, path: string, body?: unknown) =>
    app.request(`/api/loc/locA/settings/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: op }, 's')}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  expect((await (await call('op_owner', 'GET', 'automation-sending')).json()).on).toBe(false)
  expect((await call('op_agent', 'PUT', 'automation-sending', { on: true })).status).toBe(403)
  expect((await (await call('op_owner', 'GET', 'automation-sending')).json()).on).toBe(false)

  const on = await call('op_owner', 'PUT', 'automation-sending', { on: true })
  expect(on.status).toBe(200)
  expect(await on.json()).toMatchObject({ on: true, changedBy: 'Olive Owner' })
  // Saving the Sending page never flips it.
  expect((await call('op_owner', 'PATCH', 'sending', { fromName: 'Lighthouse' })).status).toBe(200)
  expect((await (await call('op_owner', 'GET', 'automation-sending')).json()).on).toBe(true)
})

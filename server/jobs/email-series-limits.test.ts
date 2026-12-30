import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { emailLimits, nextOpening } from '../lib/sending/automation-send'
import type { EmailMessage } from '../lib/sending/provider'
import { openTestShop } from '../notifications/test-shop'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { resumeDueRuns, runWorkflow } from './workflow-runner'

// An email series: sending hours, a daily cap, an exit tag, and a price line read live from a custom value.
// Real SQL, a stand-in email provider, made-up addresses. Nothing here reaches a network.

const ORIGIN = 'https://app.example.test'
// Arizona is UTC-7 all year: 18:00Z is 11am, 02:30Z the next day is 7:30pm, 15:00Z is 8am.
const MORNING = new Date('2026-06-01T18:00:00Z')
const EVENING = new Date('2026-06-02T02:30:00Z')
const NEXT_8AM = new Date('2026-06-02T15:00:00Z')
const LIMITS = { zone: 'America/Phoenix', fromHour: 8, untilHour: 19, dailyCap: 2 }

beforeEach(() => void vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests'))))
afterEach(() => vi.unstubAllGlobals())

const STEPS: WorkflowActionInput[] = [
  { type: 'send_email', config: { subject: 'One', body: 'Hi {{first_name}}' } },
  { type: 'wait', config: { days: 1 } },
  { type: 'send_email', config: { subject: 'Two', body: 'Again {{first_name}}' } },
]

async function setup(opts: { limits?: Record<string, unknown> | null; config?: Record<string, unknown>; steps?: WorkflowActionInput[]; people?: number } = {}) {
  const { db } = await openTestShop()
  const settings: Record<string, unknown> = {
    sending: { postalAddress: '1 Example Way, Phoenix, AZ 85001' },
    automationSending: { on: true },
  }
  if (opts.limits !== null) settings.emailLimits = opts.limits ?? LIMITS
  await db.query('UPDATE locations SET settings = $1 WHERE id = $2', [JSON.stringify(settings), 'shop'])
  const people = opts.people ?? 1
  for (let i = 1; i <= people; i++) {
    await db.query(
      `INSERT INTO contacts (id, location_id, name, first_name, emails) VALUES ($1, 'shop', $2, $3, $4)`,
      [`c${i}`, `Person ${i}`, `P${i}`, [`p${i}@example.test`]],
    )
  }
  const workflow = await new WorkflowsRepo(db, 'shop').create({
    name: 'Series', triggerType: 'contact_created', triggerConfig: opts.config ?? {},
  })
  await new WorkflowActionsRepo(db, 'shop').replaceAll(workflow.id, opts.steps ?? STEPS)
  const emails: EmailMessage[] = []
  let clock = MORNING
  const deps = (database: Database = db) => ({
    db: database, now: () => clock, publicOrigin: ORIGIN,
    resolveEmail: async () => ({
      ok: true as const,
      sender: { name: 'fake', sendEmail: async (m: EmailMessage) => (emails.push(m), { externalId: `e${emails.length}`, provider: 'fake' }) },
    }),
  })
  // Rows are stamped by the database's real clock; the daily cap counts by the pretend one, so stamp them to match.
  const start = async (contactId: string) => {
    const run = await runWorkflow(deps(), { locationId: 'shop', workflowId: workflow.id, contactId, triggerType: 'contact_created' })
    await db.query('UPDATE automation_sends SET created_at = $1 WHERE created_at > $1 OR created_at < $2', [clock.toISOString(), '2000-01-01'])
    return run
  }
  const at = (t: Date) => void (clock = t)
  const sweep = () => resumeDueRuns(deps())
  const runs = () => db.query<{ contact_id: string; status: string; resume_at: string | null }>('SELECT contact_id, status, resume_at FROM workflow_runs ORDER BY contact_id')
  return { db, workflow, emails, start, at, sweep, runs }
}

test('limits are read only when a zone is saved; bad hours fall back to the whole day', () => {
  expect(emailLimits(undefined)).toBeNull()
  expect(emailLimits({})).toBeNull()
  expect(emailLimits({ emailLimits: { zone: 'Not/AZone' } })).toBeNull()
  expect(emailLimits({ emailLimits: { zone: 'America/Phoenix', fromHour: 'x', dailyCap: -3 } })).toEqual({
    zone: 'America/Phoenix', fromHour: 0, untilHour: 24, dailyCap: null,
  })
})

test('nextOpening finds the next 8am, and with nextDay never today', () => {
  expect(nextOpening(EVENING, LIMITS, false)).toEqual(NEXT_8AM)
  expect(nextOpening(MORNING, LIMITS, true)).toEqual(NEXT_8AM)
})

test('without limits saved, an email goes at any hour, as before', async () => {
  const t = await setup({ limits: null })
  t.at(EVENING)
  await t.start('c1')
  expect(t.emails).toHaveLength(1)
})

test('outside the sending hours the email waits for the next morning, then goes once', async () => {
  const t = await setup()
  t.at(EVENING)
  const run = await t.start('c1')
  expect(t.emails).toHaveLength(0)
  expect(run.status).not.toBe('completed')
  t.at(NEXT_8AM)
  await t.sweep()
  expect(t.emails).toHaveLength(1)
  await t.sweep()
  expect(t.emails).toHaveLength(1)
})

test('the daily cap holds the rest until the next day, and nobody is skipped', async () => {
  const t = await setup({ people: 3, steps: [{ type: 'send_email', config: { subject: 'One', body: 'Hi' } }] })
  for (const c of ['c1', 'c2', 'c3']) await t.start(c)
  expect(t.emails).toHaveLength(2)
  const held = (await t.runs()).filter((r) => r.status !== 'completed')
  expect(held).toHaveLength(1)
  t.at(NEXT_8AM)
  await t.sweep()
  expect(t.emails).toHaveLength(3)
  expect((await t.runs()).every((r) => r.status === 'completed')).toBe(true)
})

test('an exit tag ends the run before its next email, and says why', async () => {
  const t = await setup({ config: { stopOnTag: 'ebook-buyer' } })
  await t.start('c1')
  expect(t.emails).toHaveLength(1)
  await t.db.query(`UPDATE contacts SET tags = ARRAY['Ebook-Buyer'] WHERE id = 'c1'`)
  t.at(new Date(MORNING.getTime() + 2 * 86_400_000))
  await t.sweep()
  expect(t.emails).toHaveLength(1)
  const [run] = await t.db.query<{ status: string; steps: { detail: string }[] }>('SELECT status, steps FROM workflow_runs')
  expect(run?.status).toBe('stopped')
  expect(run?.steps.at(-1)?.detail).toBe('Stopped: they left this series')
})

test('without an exit tag set, a tag changes nothing', async () => {
  const t = await setup()
  await t.start('c1')
  await t.db.query(`UPDATE contacts SET tags = ARRAY['ebook-buyer'] WHERE id = 'c1'`)
  t.at(new Date(MORNING.getTime() + 2 * 86_400_000))
  await t.sweep()
  expect(t.emails).toHaveLength(2)
})

test('the price line comes from custom values read at send time, subject and body', async () => {
  const t = await setup({
    steps: [{ type: 'send_email', config: { subject: '{{custom_values.kit_price_subject}}', body: 'It is {{custom_values.kit_price_line}}' } }],
  })
  await t.db.query(
    `INSERT INTO custom_values (id, location_id, name, key, value) VALUES ('v1','shop','a','kit_price_subject','My ebook, and the $37 price'), ('v2','shop','b','kit_price_line','$49')`,
  )
  await t.start('c1')
  expect(t.emails[0]?.subject).toBe('My ebook, and the $37 price')
  expect(t.emails[0]?.text).toContain('It is $49')
})

test('a step with an html body sends the page and the text together, values escaped, unsubscribe filled in', async () => {
  const t = await setup({
    limits: null,
    steps: [{
      type: 'send_email',
      config: {
        subject: 'Hello', body: 'Hi {{first_name}}',
        html: '<h1>Hi {{first_name}}</h1><p>{{custom_values.note}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>',
      },
    }],
  })
  await t.db.query(`UPDATE contacts SET first_name = 'A<b>' WHERE id = 'c1'`)
  await t.db.query(
    `INSERT INTO custom_values (id, location_id, key, name, value, position) VALUES ('cv1','shop','note','Note','Tom & Jerry',0)`,
  )
  await t.start('c1')
  expect(t.emails).toHaveLength(1)
  const sent = t.emails[0]!
  expect(sent.html).toMatch(/^<h1>Hi A&lt;b&gt;<\/h1><p>Tom &amp; Jerry<\/p><a href="https:\/\/app\.example\.test\/api\/public\/unsubscribe\/shop\/[\w-]+">Unsubscribe<\/a>$/)
  expect(sent.text).toContain('Hi A<b>')
  expect(sent.text).toContain('open this link:')
})

test('a step without an html body sends text only, as before', async () => {
  const t = await setup({ limits: null })
  await t.start('c1')
  expect(t.emails[0]!.html).toBeUndefined()
})

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import type { SmsMessage } from '../lib/sending/provider'
import { openTestShop } from '../notifications/test-shop'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { resumeDueRuns, runWorkflow } from './workflow-runner'

// "Stop when they reply" (workflows/automation-run/CONTEXT.md). Real SQL, a stand-in texting provider, made-up numbers.

const PHONE = '+15550100111'
// 11am in Arizona, inside texting hours.
const DAYTIME = new Date('2026-06-01T18:00:00Z')
const LATER = new Date('2026-06-03T18:00:00Z')
const STEPS: WorkflowActionInput[] = [
  { type: 'send_sms', config: { body: 'Hi {{first_name}}' } },
  { type: 'wait', config: { days: 1 } },
  { type: 'send_sms', config: { body: 'Still interested?' } },
]

beforeEach(() => void vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests'))))
afterEach(() => vi.unstubAllGlobals())

async function setup(config: Record<string, unknown> = { stopOnReply: true }, steps = STEPS) {
  const { db } = await openTestShop()
  await db.query(`UPDATE locations SET settings = '{"automationSending":{"on":true}}' WHERE id = 'shop'`)
  await db.query(
    `INSERT INTO contacts (id, location_id, name, first_name, phones, state)
     VALUES ('c1', 'shop', 'Riley Stone', 'Riley', $1, 'AZ'), ('c2', 'shop', 'Sam Poe', 'Sam', '{}', 'AZ')`,
    [[PHONE]],
  )
  const workflow = await new WorkflowsRepo(db, 'shop').create({
    name: 'Nudge', triggerType: 'contact_created', triggerConfig: config,
  })
  await new WorkflowActionsRepo(db, 'shop').replaceAll(workflow.id, steps)
  const texts: SmsMessage[] = []
  let clock = DAYTIME
  const deps = (database: Database = db) => ({
    db: database,
    now: () => clock,
    resolveSms: async () => ({
      ok: true as const,
      sender: { name: 'fake', sendSms: async (m: SmsMessage) => (texts.push(m), { externalId: `s${texts.length}`, provider: 'fake' }) },
    }),
  })
  const start = (database?: Database) =>
    runWorkflow(deps(database), { locationId: 'shop', workflowId: workflow.id, contactId: 'c1', triggerType: 'contact_created' })
  const sweep = (at: Date, database?: Database) => {
    clock = at
    return resumeDueRuns(deps(database))
  }
  // The offset is from the run's start, by the database's own clock.
  const message = (direction: string, offset: string, contactId = 'c1') =>
    db.query(
      `INSERT INTO messages (id, location_id, contact_id, direction, channel, body, created_at)
       SELECT gen_random_uuid()::text, 'shop', $1, $2, 'sms', 'Yes please', COALESCE(max(started_at), now()) + $3::interval FROM workflow_runs`,
      [contactId, direction, offset],
    )
  const call = (direction: string) =>
    db.query(
      `INSERT INTO calls (id, location_id, contact_id, direction, status, provider, created_at)
       VALUES ('k1', 'shop', 'c1', $1, 'completed', 'twilio', now() + interval '1 minute')`,
      [direction],
    )
  const row = async () =>
    (await db.query<{ status: string; finished_at: string | null; claim_token: string | null; steps: { type: string; status: string; detail: string }[] }>(
      'SELECT status, finished_at, claim_token, steps FROM workflow_runs',
    ))[0]!
  return { db, workflow, texts, start, sweep, message, call, row }
}

test('a reply while it waits ends it at the next look, long before the wait is over, and nothing more is sent', async () => {
  const t = await setup()
  await t.start()
  expect(t.texts).toHaveLength(1)
  await t.message('inbound', '1 minute')
  await t.sweep(DAYTIME)
  const run = await t.row()
  expect(run).toMatchObject({ status: 'stopped', claim_token: null })
  expect(run.finished_at).not.toBeNull()
  expect(run.steps.at(-1)).toMatchObject({ type: 'send_sms', status: 'skipped', detail: 'Stopped: they replied' })
  await t.sweep(LATER)
  expect(t.texts).toHaveLength(1)
})

test('an incoming call counts as a reply; a call we made does not', async () => {
  const t = await setup()
  await t.start()
  await t.call('outbound')
  await t.sweep(DAYTIME)
  expect((await t.row()).status).toBe('waiting')
  await t.db.query("UPDATE calls SET direction = 'inbound'")
  await t.sweep(DAYTIME)
  expect((await t.row()).status).toBe('stopped')
})

test.each([
  ['our own message', 'outbound', '1 minute', 'c1'],
  ['the message that came before it started', 'inbound', '-1 second', 'c1'],
  ["somebody else's message", 'inbound', '1 minute', 'c2'],
])('%s does not end it', async (_what, direction, offset, contactId) => {
  const t = await setup()
  await t.start()
  await t.message(direction, offset, contactId)
  await t.sweep(LATER)
  expect((await t.row()).status).toBe('completed')
  expect(t.texts).toHaveLength(2)
})

test.each([[{}], [{ stopOnReply: false }]])('without the switch (%j) a reply changes nothing', async (config) => {
  const t = await setup(config)
  await t.start()
  await t.message('inbound', '1 minute')
  await t.sweep(LATER)
  expect((await t.row()).status).toBe('completed')
  expect(t.texts).toHaveLength(2)
})

test('turning the switch on also covers people already in it', async () => {
  const t = await setup({})
  await t.start()
  await t.message('inbound', '1 minute')
  await new WorkflowsRepo(t.db, 'shop').update(t.workflow.id, { triggerConfig: { stopOnReply: true } })
  await t.sweep(DAYTIME)
  expect((await t.row()).status).toBe('stopped')
})

/** The database, with something happening just before the first statement that matches. */
function justBefore(db: Database, match: RegExp, happen: () => Promise<unknown>): Database {
  let done = false
  return {
    query: async (sql: string, params?: unknown[]) => {
      if (!done && match.test(sql)) {
        done = true
        await happen()
      }
      return db.query(sql, params)
    },
  } as Database
}

test('a reply at the last instant, just before the send is saved, still blocks the text and ends the run', async () => {
  const t = await setup()
  await t.start()
  const db = justBefore(t.db, /INSERT INTO automation_sends/, () => t.message('inbound', '1 minute'))
  await t.sweep(LATER, db)
  expect(t.texts).toHaveLength(1)
  expect((await t.row()).status).toBe('stopped')
})

test('a reply in the middle of a pass ends it before the next step of any kind', async () => {
  const t = await setup({ stopOnReply: true }, [
    { type: 'add_tag', config: { tag: 'one' } },
    { type: 'add_tag', config: { tag: 'two' } },
  ])
  // The first step's save is the first statement that moves the run on; the reply lands after it.
  let saves = 0
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      const out = await t.db.query(sql, params)
      if (/WITH advanced AS/.test(sql) && ++saves === 1) await t.message('inbound', '1 minute')
      return out
    },
  } as Database
  await t.start(db)
  expect((await t.row()).status).toBe('stopped')
  const [contact] = await t.db.query<{ tags: string[] }>("SELECT tags FROM contacts WHERE id = 'c1'")
  expect(contact!.tags).toEqual(['one'])
})

test('a text that may already have gone out is still written down before the run ends', async () => {
  const t = await setup()
  await t.start()
  // A worker saved the second text as sending, then died before the provider answered.
  await t.db.query(
    `INSERT INTO automation_sends (id, location_id, run_id, position, contact_id, channel, address, body)
     SELECT 's2', 'shop', id, 2, 'c1', 'sms', $1, 'Still interested?' FROM workflow_runs`,
    [PHONE],
  )
  await t.message('inbound', '1 minute')
  await t.sweep(LATER)
  const [send] = await t.db.query<{ status: string }>("SELECT status FROM automation_sends WHERE id = 's2'")
  expect(send!.status).toBe('uncertain')
  expect((await t.row()).steps.at(-1)!.detail).toContain('may have gone out')
  expect(t.texts).toHaveLength(1)
})

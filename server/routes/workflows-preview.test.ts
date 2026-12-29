import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { resumeDueRuns, runWorkflow } from '../jobs/workflow-runner'
import { CustomValuesRepo } from '../repos/custom-values-repo'
import { LocationSettingsRepo } from '../repos/location-settings-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { workflowsRoute } from './workflows'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

/** Every row in every table, so a change anywhere shows up. */
async function snapshot(db: Database) {
  const tables = await db.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
  )
  const rows: Record<string, unknown[]> = {}
  for (const { name } of tables) {
    const found = await db.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM "${name}" t ORDER BY 1`)
    rows[name] = found.map((r) => r.row)
  }
  return rows
}

/** The real route and runner on in-process Postgres. The workflow is left as a draft. */
async function setup(steps: WorkflowActionInput[]) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  for (const loc of ['locA', 'locB']) {
    await db.query('INSERT INTO locations (id, name, slug) VALUES ($1, $1, $1)', [loc])
    await db.query(
      "INSERT INTO contacts (id, location_id, name, first_name, tags) VALUES ($1, $2, 'Derek Sull', 'Derek', '{old}')",
      [`contact-${loc}`, loc],
    )
  }
  await new CustomValuesRepo(db, 'locA').create({ name: 'Business Name', value: 'Lighthouse Realty' })
  const workflow = await new WorkflowsRepo(db, 'locA').create({ name: 'Welcome', triggerType: 'contact_created' })
  await new WorkflowActionsRepo(db, 'locA').replaceAll(workflow.id, steps)

  const statements: string[] = []
  const recording: Database = {
    query: (sql, params) => {
      statements.push(sql)
      return db.query(sql, params)
    },
  }
  const preview = (contactId: string | null, location = 'locA') => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('operatorId', 'op1')
      c.set('locationId', location)
      await next()
    })
    app.route('/', workflowsRoute({ db: recording }))
    return app.request(`/${workflow.id}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactId }),
    })
  }
  return { db, workflowId: workflow.id, preview, statements }
}

const LONG = 'This message is longer than the sixty characters a saved run keeps in its own summary.'

const EVERY_KIND: WorkflowActionInput[] = [
  { type: 'add_tag', config: { tag: ' new-lead ' } },
  { type: 'add_tag', config: {} },
  { type: 'send_sms', config: { body: `Hi {{first_name}} from {{custom_values.business_name}}. ${LONG}` } },
  { type: 'wait', config: { days: 2, hours: 1 } },
  { type: 'send_email', config: { subject: 'For {{first_name}}', body: 'Still here, {{first_name}}?' } },
]

test('a dry run of a draft shows every step, including the ones after a wait', async () => {
  const { preview } = await setup(EVERY_KIND)
  const res = await preview('contact-locA')

  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    listNotice: null,
    sending: false,
    steps: [
      { position: 0, type: 'add_tag', outcome: 'run', detail: 'Would add the tag "new-lead"' },
      { position: 1, type: 'add_tag', outcome: 'skip', detail: 'No tag configured' },
      {
        position: 2,
        type: 'send_sms',
        outcome: 'run',
        detail: 'Would log this SMS without sending it',
        message: { channel: 'sms', subject: null, body: `Hi Derek from Lighthouse Realty. ${LONG}` },
      },
      { position: 3, type: 'wait', outcome: 'wait', detail: 'Would wait 2 days 1 hour' },
      {
        position: 4,
        type: 'send_email',
        outcome: 'run',
        detail: 'Would log this email without sending it',
        message: { channel: 'email', subject: 'For Derek', body: 'Still here, Derek?' },
      },
    ],
  })
})

test('a dry run only reads, changes no table and leaves nothing to continue later', async () => {
  const { db, preview, statements } = await setup(EVERY_KIND)
  const before = await snapshot(db)
  // Make sure the snapshot can see the tables a real run changes.
  expect(Object.keys(before)).toEqual(expect.arrayContaining(['contacts', 'timeline_events', 'workflow_runs']))

  expect((await preview('contact-locA')).status).toBe(200)

  expect(statements.length).toBeGreaterThan(0)
  expect(statements.filter((sql) => !/^\s*SELECT\b/i.test(sql))).toEqual([])
  expect(await snapshot(db)).toEqual(before)
  await resumeDueRuns({ db, now: () => new Date('2099-01-01T00:00:00Z') })
  expect(await snapshot(db)).toEqual(before)
})

test.each([['contact-locA'], [null]])(
  'a dry run does, skips and waits on the same steps as a real run (contact: %s)',
  async (contactId) => {
    const { db, workflowId, preview } = await setup([
      ...EVERY_KIND,
      { type: 'launch_rocket', config: {} } as unknown as WorkflowActionInput,
    ])
    const res = await preview(contactId)
    expect(res.status).toBe(200)
    const { steps } = (await res.json()) as { steps: { position: number; type: string; outcome: string }[] }

    let clock = new Date('2026-01-01T00:00:00Z')
    const now = () => clock
    const payload = { locationId: 'locA', workflowId, contactId, triggerType: 'contact_created' }
    const first = await runWorkflow({ db, now }, payload)
    expect(first.status).toBe('waiting')
    clock = new Date('2026-01-04T00:00:00Z')
    await resumeDueRuns({ db, now })
    const [run] = await db.query<{ status: string; steps: { position: number; type: string; status: string }[] }>(
      'SELECT status, steps FROM workflow_runs WHERE id = $1',
      [first.id],
    )
    expect(run?.status).toBe('completed')

    const outcome: Record<string, string> = { done: 'run', skipped: 'skip', waiting: 'wait' }
    // A finished wait may be saved as done, so match waits by type.
    const real = (run?.steps ?? []).map((s) => ({
      position: s.position,
      type: s.type,
      outcome: s.type === 'wait' ? 'wait' : outcome[s.status],
    }))
    expect(steps.map(({ position, type, outcome }) => ({ position, type, outcome }))).toEqual(real)
  },
)

test('a dry run shows the same message a real run saves', async () => {
  const { db, workflowId, preview } = await setup(EVERY_KIND.slice(0, 3))
  const res = await preview('contact-locA')
  expect(res.status).toBe(200)
  const { steps } = (await res.json()) as { steps: { message?: object }[] }

  await runWorkflow(
    { db },
    { locationId: 'locA', workflowId, contactId: 'contact-locA', triggerType: 'contact_created' },
  )
  const [saved] = await db.query<{ payload: object }>(
    "SELECT payload FROM timeline_events WHERE type = 'automation_action'",
  )
  expect(steps[2]?.message).toBeDefined()
  expect(saved?.payload).toMatchObject(steps[2]?.message ?? {})
})

test('a dry run without a contact shows the steps that need one as skipped', async () => {
  const { preview } = await setup(EVERY_KIND)
  const res = await preview(null)

  expect(res.status).toBe(200)
  const { steps } = (await res.json()) as { steps: { outcome: string; detail: string }[] }
  expect(steps.map((s) => [s.outcome, s.detail])).toEqual([
    ['skip', 'No contact to tag'],
    ['skip', 'No tag configured'],
    ['skip', 'No contact to send SMS'],
    ['wait', 'Would wait 2 days 1 hour'],
    ['skip', 'No contact to send Email'],
  ])
})

test('a dry run says when a wait has no time set', async () => {
  const { preview } = await setup([{ type: 'wait', config: {} }])
  const res = await preview(null)

  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    listNotice: null,
    sending: false,
    steps: [
      { position: 0, type: 'wait', outcome: 'wait', detail: 'No wait time set, so it would continue soon after' },
    ],
  })
})

test('a dry run cannot use another location’s workflow or contact', async () => {
  const { preview } = await setup(EVERY_KIND)

  const workflow = await preview('contact-locB', 'locB')
  expect([workflow.status, await workflow.text()]).toEqual([404, '{"error":"not found"}'])

  for (const id of ['contact-locB', 'missing']) {
    const contact = await preview(id)
    expect([contact.status, await contact.text()]).toEqual([404, '{"error":"contact not found"}'])
  }
})

// The newer steps (workflows/automation-dry-run/CONTEXT.md rule 12): a dry run reads the same facts a real run
// reads just before each step, and carries each step's would-be change to the later steps, in memory only.
async function setupTeamAndDeal(db: Database) {
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_riley','riley@example.test','Riley Park','owner','x')")
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_gone','gone@example.test','Gone Person','owner','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_riley','locA')")
  await db.query("INSERT INTO pipelines (id, location_id, name) VALUES ('pipe','locA','Sales')")
  await db.query(
    "INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('s_new','locA','pipe','New',0), ('s_offer','locA','pipe','Offer',1)",
  )
  await db.query(
    "INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, status) VALUES ('deal1','locA','pipe','s_new','contact-locA','12 Elm St','open')",
  )
}

const NEWER: WorkflowActionInput[] = [
  { type: 'create_task', config: { title: 'Call {{first_name}}', dueInDays: 2 } },
  { type: 'remove_tag', config: { tag: 'old' } },
  { type: 'remove_tag', config: { tag: 'old' } },
  { type: 'move_deal', config: { stageId: 's_offer' } },
  { type: 'move_deal', config: { stageId: 's_offer' } },
  { type: 'assign_owner', config: { operatorId: 'op_riley' } },
  { type: 'assign_owner', config: { operatorId: 'op_riley' } },
  { type: 'wait', config: { days: 1 } },
  { type: 'move_deal', config: { stageId: 's_gone' } },
  { type: 'assign_owner', config: { operatorId: 'op_gone' } },
  { type: 'notify_team', config: { to: 'owner', message: 'Call {{first_name}}' } },
  { type: 'notify_team', config: { to: 'everyone', message: 'Hi team' } },
]

test('a dry run plans the newer steps, and later steps see what earlier ones would change', async () => {
  const { db, preview } = await setup(NEWER)
  await setupTeamAndDeal(db)
  const res = await preview('contact-locA')
  expect(res.status).toBe(200)
  const { steps } = (await res.json()) as { steps: { outcome: string; detail: string }[] }
  expect(steps.map((s) => [s.outcome, s.detail])).toEqual([
    ['run', 'Would create task "Call Derek", due in 2 days'],
    ['run', 'Would remove the tag "old"'],
    ['run', 'No "old" tag to remove, so nothing would change'],
    ['run', 'Would move deal "12 Elm St" to Offer'],
    ['run', 'Deal "12 Elm St" is already in Offer, so nothing would change'],
    ['run', 'Would assign to Riley Park'],
    ['run', 'Already owned by Riley Park, so nothing would change'],
    ['wait', 'Would wait 1 day'],
    ['skip', 'The stage was removed'],
    ['skip', 'That person is no longer on this team'],
    ['run', 'Would alert Riley Park: "Call Derek"'],
    ['run', 'Would alert the team: "Hi team"'],
  ])
})

test('a dry run of the newer steps only reads and changes no table', async () => {
  const { db, preview, statements } = await setup(NEWER)
  await setupTeamAndDeal(db)
  const before = await snapshot(db)
  expect((await preview('contact-locA')).status).toBe(200)
  expect(statements.filter((sql) => !/^\s*SELECT\b/i.test(sql))).toEqual([])
  expect(await snapshot(db)).toEqual(before)
})

test.each([['contact-locA'], [null]])(
  'a dry run of the newer steps does and skips the same steps as a real run (contact: %s)',
  async (contactId) => {
    const { db, workflowId, preview } = await setup(NEWER)
    await setupTeamAndDeal(db)
    const { steps } = (await (await preview(contactId)).json()) as { steps: { position: number; type: string; outcome: string }[] }

    let clock = new Date('2026-01-01T00:00:00Z')
    const now = () => clock
    const first = await runWorkflow({ db, now }, { locationId: 'locA', workflowId, contactId, triggerType: 'contact_created' })
    expect(first.status).toBe('waiting')
    clock = new Date('2026-01-03T00:00:00Z')
    await resumeDueRuns({ db, now })
    const [run] = await db.query<{ status: string; steps: { position: number; type: string; status: string }[] }>(
      'SELECT status, steps FROM workflow_runs WHERE id = $1',
      [first.id],
    )
    expect(run?.status).toBe('completed')
    const outcome: Record<string, string> = { done: 'run', skipped: 'skip', waiting: 'wait' }
    const real = (run?.steps ?? []).map((s) => ({ position: s.position, type: s.type, outcome: s.type === 'wait' ? 'wait' : outcome[s.status] }))
    expect(steps.map(({ position, type, outcome }) => ({ position, type, outcome }))).toEqual(real)
  },
)

test('it says whether this location really sends, so nobody runs it for real by mistake', async () => {
  const { db, preview } = await setup([{ type: 'send_sms', config: { body: 'Hi' } }])
  const sending = async () => ((await (await preview('contact-locA')).json()) as { sending: boolean }).sending
  expect(await sending()).toBe(false)
  await new LocationSettingsRepo(db, 'locA').setAutomationSending(true, 'owner')
  expect(await sending()).toBe(true)
})

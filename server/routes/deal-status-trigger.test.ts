import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import { ContactsRepo } from '../repos/contacts-repo'
import { OpportunitiesRepo } from '../repos/opportunities-repo'
import { PipelinesRepo } from '../repos/pipelines-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { assistantRoute } from './assistant'
import { federationRoute } from './federation'
import { opportunitiesRoute } from './opportunities'
import { workflowsRoute } from './workflows'

// Rules 21 to 24 in workflows/automation-start/CONTEXT.md: a "Deal status changed" automation
// names one status, and changing a deal to that status starts the automation once, keyed by the
// saved status change, whether the change was made on the deals board or confirmed from the assistant.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const OTHER = 'loc_other'
const TOKEN = 'test-federation-token'
const NEEDS_STATUS = 'Pick the deal status that starts this automation.'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ($2,'Other','other')", [LOC, OTHER])

  const pipes = new PipelinesRepo(db, LOC)
  const sellers = await pipes.createPipeline('Sellers')
  const lead = sellers.stages[0]!
  const offer = await pipes.addStage(sellers.id, 'Offer made')

  // A live "Deal status changed: <status>" automation that marks whoever it runs for.
  const live = async (status: string, mark: string) => {
    const wf = await new WorkflowsRepo(db, LOC).create({
      name: mark,
      triggerType: 'deal_status_changed',
      triggerConfig: { status },
    })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: mark } }])
    return wf
  }
  const onWon = await live('won', 'deal-won')
  const onLost = await live('lost', 'deal-lost')

  const events: WorkflowEvent[] = []
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    await dispatchWorkflowEvent({ db }, e)
  }

  const app = new Hono<AppEnv>()
  app.use('/loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', LOC)
    await next()
  })
  app.route('/loc/opportunities', opportunitiesRoute({ db, dispatch }))
  app.route('/loc/workflows', workflowsRoute({ db }))
  app.route('/loc/assistant', assistantRoute({ db, dispatch }))
  app.route('/', federationRoute({ db, federationServiceToken: TOKEN, dispatch }))

  const olivia = await new ContactsRepo(db, LOC).upsertByMatch({ name: 'Olivia Reed', phone: '+15125550148' }, 'manual')
  const deal = (await new OpportunitiesRepo(db, LOC).create({
    pipelineId: sellers.id,
    stageId: lead.id,
    name: '14 Elm St',
    contactId: olivia.id,
  }))!
  return { db, app, events, olivia, deal, sellers, lead, offer, onWon, onLost }
}

const send = (app: Hono<AppEnv>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const runs = (db: PgliteDatabase) =>
  db.query<{ workflow_id: string; contact_id: string | null; event_key: string | null }>(
    "SELECT workflow_id, contact_id, event_key FROM workflow_runs WHERE trigger_type = 'deal_status_changed' ORDER BY started_at",
  )

const changes = (db: PgliteDatabase) =>
  db.query<{ id: string; opportunity_id: string; status: string; source: string }>(
    'SELECT id, opportunity_id, status, source FROM opportunity_status_changes ORDER BY created_at',
  )

const statusOf = async (db: PgliteDatabase, id: string) =>
  (await db.query<{ status: string }>('SELECT status FROM opportunities WHERE id=$1', [id]))[0]?.status

const mark = (app: Hono<AppEnv>, dealId: string, status: string) =>
  send(app, 'PATCH', `/loc/opportunities/${dealId}`, { status })

const confirm = (app: Hono<AppEnv>, opportunityId: string, status: string) =>
  send(app, 'POST', '/loc/assistant/confirm', { verb: 'set_opportunity_status', params: { opportunityId, status } })

describe('rule 21: a "Deal status changed" automation names its status', () => {
  test('making one without a status, or with a status deals do not have, is refused', async () => {
    const { app } = await setup()
    for (const triggerConfig of [undefined, {}, { status: '' }, { status: 7 }, { status: 'closed' }, { status: 'WON' }]) {
      const res = await send(app, 'POST', '/loc/workflows', { name: 'No status', triggerType: 'deal_status_changed', triggerConfig })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe(NEEDS_STATUS)
    }
  })

  test('each of the four statuses is saved', async () => {
    const { app } = await setup()
    for (const status of ['won', 'lost', 'abandoned', 'open']) {
      const res = await send(app, 'POST', '/loc/workflows', {
        name: `On ${status}`,
        triggerType: 'deal_status_changed',
        triggerConfig: { status },
      })
      expect(res.status).toBe(201)
      const { workflow } = (await res.json()) as { workflow: { trigger_config: { status: string } } }
      expect(workflow.trigger_config).toEqual({ status })
    }
  })

  test('switching an automation to "Deal status changed", or clearing its status, needs a status', async () => {
    const { app, onWon } = await setup()
    const made = await send(app, 'POST', '/loc/workflows', { name: 'New ones', triggerType: 'contact_created' })
    const { workflow } = (await made.json()) as { workflow: { id: string } }
    const sw = await send(app, 'PATCH', `/loc/workflows/${workflow.id}`, { triggerType: 'deal_status_changed' })
    expect(sw.status).toBe(400)
    const clear = await send(app, 'PATCH', `/loc/workflows/${onWon.id}`, { triggerConfig: { status: '' } })
    expect(clear.status).toBe(400)
    const odd = await send(app, 'PATCH', `/loc/workflows/${onWon.id}`, { triggerConfig: { status: 'closed' } })
    expect(odd.status).toBe(400)
    expect(((await odd.json()) as { error: string }).error).toBe(NEEDS_STATUS)
  })
})

describe('rule 22: changing a deal to a status starts that status\'s automations once', () => {
  test("marking a deal won on the board starts only the won automation, for the deal's contact, keyed by the change", async () => {
    const { db, app, events, deal, olivia, onWon } = await setup()
    const res = await mark(app, deal.id, 'won')
    expect(res.status).toBe(200)
    const [ch] = await changes(db)
    expect(ch).toMatchObject({ opportunity_id: deal.id, status: 'won', source: 'manual' })
    expect(events.map((e) => e.eventKey)).toEqual([`deal_status_changed:status_change:${ch!.id}`])
    const r = await runs(db)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ workflow_id: onWon.id, contact_id: olivia.id, event_key: `deal_status_changed:status_change:${ch!.id}` })
    const tags = (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [olivia.id]))[0]!.tags
    expect(tags).toContain('deal-won')
    expect(tags).not.toContain('deal-lost')
  })

  test('marking a deal with the status it already has starts nothing', async () => {
    const { db, app, deal } = await setup()
    expect((await mark(app, deal.id, 'open')).status).toBe(200)
    expect(await changes(db)).toHaveLength(0)
    await mark(app, deal.id, 'won')
    expect((await mark(app, deal.id, 'won')).status).toBe(200)
    expect(await changes(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('two clicks on Won at once start the automation once', async () => {
    const { db, app, deal } = await setup()
    const [a, b] = await Promise.all([mark(app, deal.id, 'won'), mark(app, deal.id, 'won')])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await changes(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('reopening the deal and marking it won again starts it again, and a reopen automation runs on the reopen', async () => {
    const { db, app, deal, onWon } = await setup()
    const reopen = await send(app, 'POST', '/loc/workflows', {
      name: 'reopened',
      triggerType: 'deal_status_changed',
      triggerConfig: { status: 'open' },
    })
    const { workflow } = (await reopen.json()) as { workflow: { id: string } }
    await new WorkflowsRepo(db, LOC).update(workflow.id, { status: 'live' })
    await mark(app, deal.id, 'won')
    await mark(app, deal.id, 'open')
    await mark(app, deal.id, 'won')
    const r = await runs(db)
    expect(r.map((x) => x.workflow_id)).toEqual([onWon.id, workflow.id, onWon.id])
    expect(new Set(r.map((x) => x.event_key)).size).toBe(3)
  })

  test('a draft automation, or one in another location, starts nothing', async () => {
    const { db, app, deal, onWon } = await setup()
    await new WorkflowsRepo(db, LOC).update(onWon.id, { status: 'draft' })
    const theirs = await new WorkflowsRepo(db, OTHER).create({
      name: 'theirs',
      triggerType: 'deal_status_changed',
      triggerConfig: { status: 'won' },
    })
    await new WorkflowsRepo(db, OTHER).update(theirs.id, { status: 'live' })
    await mark(app, deal.id, 'won')
    expect(await changes(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(0)
  })

  test('the same change delivered twice starts the automation once', async () => {
    const { db, app, events, deal } = await setup()
    await mark(app, deal.id, 'won')
    await dispatchWorkflowEvent({ db }, events[0]!)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a deal with no contact still starts the automation, with no contact', async () => {
    const { db, app, sellers, lead } = await setup()
    const bare = (await new OpportunitiesRepo(db, LOC).create({ pipelineId: sellers.id, stageId: lead.id, name: 'No contact' }))!
    await mark(app, bare.id, 'won')
    const r = await runs(db)
    expect(r).toHaveLength(1)
    expect(r[0]!.contact_id).toBeNull()
  })

  test("another location's deal can't be marked, and starts nothing", async () => {
    const { db, app } = await setup()
    const theirPipe = await new PipelinesRepo(db, OTHER).createPipeline('Theirs')
    const theirs = (await new OpportunitiesRepo(db, OTHER).create({
      pipelineId: theirPipe.id,
      stageId: theirPipe.stages[0]!.id,
      name: 'Not ours',
    }))!
    expect((await mark(app, theirs.id, 'won')).status).toBe(404)
    expect(await statusOf(db, theirs.id)).toBe('open')
    expect(await changes(db)).toHaveLength(0)
  })
})

describe('rule 23: a status change confirmed from the staff assistant sends the same event', () => {
  test('a change the assistant proposed starts the automation only once a person confirms it', async () => {
    const { db, app, deal, onLost } = await setup()
    expect(await runs(db)).toHaveLength(0)
    const res = await confirm(app, deal.id, 'lost')
    expect(res.status).toBe(200)
    expect((await changes(db)).map((c) => c.source)).toEqual(['assistant'])
    expect((await runs(db)).map((x) => x.workflow_id)).toEqual([onLost.id])
    const again = await confirm(app, deal.id, 'lost')
    expect(again.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a change confirmed through the hub starts the automation once', async () => {
    const { db, app, deal } = await setup()
    const res = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'set_opportunity_status', params: { opportunityId: deal.id, status: 'won' } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(res.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })
})

describe('rule 24: only the four statuses are saved, and other deal changes start nothing', () => {
  test('a board change or a confirm with a status deals do not have is refused and changes nothing', async () => {
    const { db, app, deal } = await setup()
    for (const status of ['closed', '', 'WON']) {
      expect((await mark(app, deal.id, status)).status).toBe(400)
      expect((await confirm(app, deal.id, status)).status).toBe(400)
      expect(await statusOf(db, deal.id)).toBe('open')
    }
    expect(await changes(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })

  test('the save itself refuses a status deals do not have, so a new caller cannot slip one in', async () => {
    const { db, deal } = await setup()
    const repo = new OpportunitiesRepo(db, LOC)
    for (const status of ['closed', '', 'WON']) {
      const out = await repo.setStatusReporting(deal.id, status, 'manual')
      expect(out.changeId).toBeNull()
      expect(await statusOf(db, deal.id)).toBe('open')
    }
    expect(await changes(db)).toHaveLength(0)
  })

  test('a new deal, a stage move or a detail edit starts nothing for status automations', async () => {
    const { db, app, deal, sellers, lead, offer, olivia } = await setup()
    const made = await send(app, 'POST', '/loc/opportunities', {
      pipelineId: sellers.id,
      stageId: lead.id,
      name: '9 Oak Ave',
      contactId: olivia.id,
    })
    expect(made.status).toBe(201)
    expect((await send(app, 'PATCH', `/loc/opportunities/${deal.id}`, { stageId: offer.id })).status).toBe(200)
    expect((await send(app, 'PATCH', `/loc/opportunities/${deal.id}`, { name: '14 Elm Street' })).status).toBe(200)
    expect(await changes(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })
})

describe('the whole app hands the deal routes the automation starter', () => {
  test('a board change and a change confirmed in the web app or the hub each send the status event', async () => {
    const { db, deal } = await setup()
    await db.query(
      "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
    )
    await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [LOC])
    const sent: WorkflowEvent[] = []
    const dispatch = async (e: WorkflowEvent) => {
      sent.push(e)
    }
    const app = createApp({
      db,
      sessionSecret: 'test-session',
      webhookSecret: 'test-webhook',
      secure: false,
      dispatch,
      federationServiceToken: TOKEN,
    })
    const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, 'test-session')}`

    const board = await send(app, 'PATCH', `/api/loc/${LOC}/opportunities/${deal.id}`, { status: 'won' }, { cookie })
    expect(board.status).toBe(200)
    const web = await send(
      app,
      'POST',
      `/api/loc/${LOC}/assistant/confirm`,
      { verb: 'set_opportunity_status', params: { opportunityId: deal.id, status: 'lost' } },
      { cookie },
    )
    expect(web.status).toBe(200)
    const hub = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'set_opportunity_status', params: { opportunityId: deal.id, status: 'open' } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(hub.status).toBe(200)
    expect(sent.map((e) => [e.triggerType, e.dealStatus])).toEqual([
      ['deal_status_changed', 'won'],
      ['deal_status_changed', 'lost'],
      ['deal_status_changed', 'open'],
    ])
  })
})

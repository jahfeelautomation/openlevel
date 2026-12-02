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

// Rules 17 to 20 in workflows/automation-start/CONTEXT.md: a "Deal moved to a stage" automation
// names its stage, and moving a deal into that stage starts the automation once, keyed by the
// saved move, whether the move was made on the deals board or confirmed from the assistant.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const OTHER = 'loc_other'
const TOKEN = 'test-federation-token'
const NEEDS_STAGE = 'Pick the stage that starts this automation.'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ($2,'Other','other')", [LOC, OTHER])

  // One pipeline, "Sellers", with three stages, and a second pipeline with its own stage.
  const pipes = new PipelinesRepo(db, LOC)
  const sellers = await pipes.createPipeline('Sellers')
  const lead = sellers.stages[0]!
  const offer = await pipes.addStage(sellers.id, 'Offer made')
  const closing = await pipes.addStage(sellers.id, 'Closing')
  const buyers = await pipes.createPipeline('Buyers')
  const touring = buyers.stages[0]!
  const elsewhere = (await new PipelinesRepo(db, OTHER).createPipeline('Theirs')).stages[0]!

  // A live "Deal moved to: <stage>" automation that marks whoever it runs for.
  const live = async (stageId: string, mark: string) => {
    const wf = await new WorkflowsRepo(db, LOC).create({
      name: mark,
      triggerType: 'deal_stage_changed',
      triggerConfig: { stageId },
    })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: mark } }])
    return wf
  }
  const onOffer = await live(offer.id, 'offer-made')
  const onClosing = await live(closing.id, 'closing')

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
  return { db, app, events, olivia, deal, sellers, lead, offer, closing, touring, elsewhere, onOffer, onClosing }
}

const send = (app: Hono<AppEnv>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const runs = (db: PgliteDatabase) =>
  db.query<{ workflow_id: string; contact_id: string | null; event_key: string | null }>(
    "SELECT workflow_id, contact_id, event_key FROM workflow_runs WHERE trigger_type = 'deal_stage_changed' ORDER BY started_at",
  )

const moves = (db: PgliteDatabase) =>
  db.query<{ id: string; opportunity_id: string; stage_id: string; source: string }>(
    'SELECT id, opportunity_id, stage_id, source FROM opportunity_stage_moves ORDER BY created_at',
  )

const stageOf = async (db: PgliteDatabase, id: string) =>
  (await db.query<{ stage_id: string }>('SELECT stage_id FROM opportunities WHERE id=$1', [id]))[0]?.stage_id

const move = (app: Hono<AppEnv>, dealId: string, stageId: string) =>
  send(app, 'PATCH', `/loc/opportunities/${dealId}`, { stageId })

describe('rule 17: a "Deal moved to a stage" automation names its stage', () => {
  test('making one without a stage, or with a stage that is not in this location, is refused', async () => {
    const { app, elsewhere } = await setup()
    for (const triggerConfig of [undefined, {}, { stageId: '' }, { stageId: 7 }, { stageId: 'nope' }, { stageId: elsewhere.id }]) {
      const res = await send(app, 'POST', '/loc/workflows', { name: 'No stage', triggerType: 'deal_stage_changed', triggerConfig })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe(NEEDS_STAGE)
    }
  })

  test('the stage is saved', async () => {
    const { app, closing } = await setup()
    const res = await send(app, 'POST', '/loc/workflows', {
      name: 'Closing soon',
      triggerType: 'deal_stage_changed',
      triggerConfig: { stageId: closing.id },
    })
    expect(res.status).toBe(201)
    const { workflow } = (await res.json()) as { workflow: { trigger_config: { stageId: string } } }
    expect(workflow.trigger_config).toEqual({ stageId: closing.id })
  })

  test('switching an automation to "Deal moved to a stage", or clearing its stage, needs a stage', async () => {
    const { app, onOffer, elsewhere } = await setup()
    const made = await send(app, 'POST', '/loc/workflows', { name: 'New ones', triggerType: 'contact_created' })
    const { workflow } = (await made.json()) as { workflow: { id: string } }
    const sw = await send(app, 'PATCH', `/loc/workflows/${workflow.id}`, { triggerType: 'deal_stage_changed' })
    expect(sw.status).toBe(400)
    const clear = await send(app, 'PATCH', `/loc/workflows/${onOffer.id}`, { triggerConfig: { stageId: '' } })
    expect(clear.status).toBe(400)
    const foreign = await send(app, 'PATCH', `/loc/workflows/${onOffer.id}`, { triggerConfig: { stageId: elsewhere.id } })
    expect(foreign.status).toBe(400)
    expect(((await foreign.json()) as { error: string }).error).toBe(NEEDS_STAGE)
  })
})

describe("rule 18: moving a deal into a stage starts that stage's automations once", () => {
  test("a move on the deals board starts only that stage's automation, for the deal's contact, keyed by the move", async () => {
    const { db, app, events, deal, offer, olivia, onOffer } = await setup()
    const res = await move(app, deal.id, offer.id)
    expect(res.status).toBe(200)
    const [m] = await moves(db)
    expect(m).toMatchObject({ opportunity_id: deal.id, stage_id: offer.id, source: 'manual' })
    expect(events.map((e) => e.eventKey)).toEqual([`deal_stage_changed:stage_move:${m!.id}`])
    const r = await runs(db)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ workflow_id: onOffer.id, contact_id: olivia.id, event_key: `deal_stage_changed:stage_move:${m!.id}` })
    const tags = (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [olivia.id]))[0]!.tags
    expect(tags).toContain('offer-made')
    expect(tags).not.toContain('closing')
  })

  test('moving a deal to the stage it is already in starts nothing', async () => {
    const { db, app, deal, lead, offer } = await setup()
    expect((await move(app, deal.id, lead.id)).status).toBe(200)
    expect(await moves(db)).toHaveLength(0)
    await move(app, deal.id, offer.id)
    expect((await move(app, deal.id, offer.id)).status).toBe(200)
    expect(await moves(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('two moves to the same stage at once start the automation once', async () => {
    const { db, app, deal, offer } = await setup()
    const [a, b] = await Promise.all([move(app, deal.id, offer.id), move(app, deal.id, offer.id)])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await moves(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('moving the deal away and back starts it again', async () => {
    const { db, app, deal, lead, offer, onOffer } = await setup()
    await move(app, deal.id, offer.id)
    await move(app, deal.id, lead.id)
    await move(app, deal.id, offer.id)
    const r = await runs(db)
    expect(r.map((x) => x.workflow_id)).toEqual([onOffer.id, onOffer.id])
    expect(new Set(r.map((x) => x.event_key)).size).toBe(2)
  })

  test('a draft automation, or one in another location, starts nothing', async () => {
    const { db, app, deal, offer, onOffer } = await setup()
    await new WorkflowsRepo(db, LOC).update(onOffer.id, { status: 'draft' })
    const theirs = await new WorkflowsRepo(db, OTHER).create({
      name: 'theirs',
      triggerType: 'deal_stage_changed',
      triggerConfig: { stageId: offer.id },
    })
    await new WorkflowsRepo(db, OTHER).update(theirs.id, { status: 'live' })
    await move(app, deal.id, offer.id)
    expect(await moves(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(0)
  })

  test('the same move delivered twice starts the automation once', async () => {
    const { db, app, events, deal, offer } = await setup()
    await move(app, deal.id, offer.id)
    await dispatchWorkflowEvent({ db }, events[0]!)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a deal with no contact still starts the automation, with no contact', async () => {
    const { db, app, sellers, lead, offer } = await setup()
    const bare = (await new OpportunitiesRepo(db, LOC).create({ pipelineId: sellers.id, stageId: lead.id, name: 'No contact' }))!
    await move(app, bare.id, offer.id)
    const r = await runs(db)
    expect(r).toHaveLength(1)
    expect(r[0]!.contact_id).toBeNull()
  })

  test('a deal created in a stage starts nothing for that stage', async () => {
    const { db, app, sellers, offer, olivia } = await setup()
    const res = await send(app, 'POST', '/loc/opportunities', {
      pipelineId: sellers.id,
      stageId: offer.id,
      name: '9 Oak Ave',
      contactId: olivia.id,
    })
    expect(res.status).toBe(201)
    expect(await moves(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })
})

describe('rule 19: a move confirmed from the staff assistant sends the same event', () => {
  test('a move the assistant proposed starts the automation only once a person confirms it', async () => {
    const { db, app, deal, closing, onClosing } = await setup()
    const proposal = { verb: 'move_opportunity', params: { opportunityId: deal.id, stageId: closing.id } }
    expect(await runs(db)).toHaveLength(0)
    const res = await send(app, 'POST', '/loc/assistant/confirm', proposal)
    expect(res.status).toBe(200)
    expect((await moves(db)).map((m) => m.source)).toEqual(['assistant'])
    const r = await runs(db)
    expect(r.map((x) => x.workflow_id)).toEqual([onClosing.id])
    const again = await send(app, 'POST', '/loc/assistant/confirm', proposal)
    expect(again.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a move confirmed through the hub starts the automation once', async () => {
    const { db, app, deal, closing } = await setup()
    const res = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'move_opportunity', params: { opportunityId: deal.id, stageId: closing.id } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(res.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })
})

describe("rule 20: a move outside the deal's own pipeline is refused, and other deal changes start nothing", () => {
  test('a confirmed move to a stage in another pipeline or location is refused and starts nothing', async () => {
    const { db, app, deal, lead, touring, elsewhere } = await setup()
    for (const stageId of [touring.id, elsewhere.id]) {
      const res = await send(app, 'POST', '/loc/assistant/confirm', {
        verb: 'move_opportunity',
        params: { opportunityId: deal.id, stageId },
      })
      expect(res.status).toBe(400)
      expect(await stageOf(db, deal.id)).toBe(lead.id)
    }
    expect(await moves(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })

  test('the saved move itself refuses a stage outside the deal\'s pipeline', async () => {
    const { db, deal, lead, touring, elsewhere } = await setup()
    const repo = new OpportunitiesRepo(db, LOC)
    for (const stageId of [touring.id, elsewhere.id]) {
      const r = await repo.moveReporting(deal.id, stageId, 'manual')
      expect(r.moveId).toBeNull()
      expect(await stageOf(db, deal.id)).toBe(lead.id)
    }
    expect(await moves(db)).toHaveLength(0)
  })

  test('a board move to a stage in another pipeline or location is refused', async () => {
    const { db, app, deal, lead, touring, elsewhere } = await setup()
    for (const stageId of [touring.id, elsewhere.id]) {
      expect((await move(app, deal.id, stageId)).status).toBe(400)
    }
    expect(await stageOf(db, deal.id)).toBe(lead.id)
    expect(await runs(db)).toHaveLength(0)
  })

  test('marking a deal won, or editing its details, starts nothing', async () => {
    const { db, app, deal } = await setup()
    expect((await send(app, 'PATCH', `/loc/opportunities/${deal.id}`, { status: 'won' })).status).toBe(200)
    expect((await send(app, 'PATCH', `/loc/opportunities/${deal.id}`, { name: '14 Elm Street' })).status).toBe(200)
    expect(await moves(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })
})

describe('the whole app hands the deal routes the automation starter', () => {
  test('a board move and a move confirmed in the web app or the hub each send the stage event', async () => {
    const { db, deal, offer, closing, lead } = await setup()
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

    const board = await send(app, 'PATCH', `/api/loc/${LOC}/opportunities/${deal.id}`, { stageId: offer.id }, { cookie })
    expect(board.status).toBe(200)
    const web = await send(
      app,
      'POST',
      `/api/loc/${LOC}/assistant/confirm`,
      { verb: 'move_opportunity', params: { opportunityId: deal.id, stageId: closing.id } },
      { cookie },
    )
    expect(web.status).toBe(200)
    const hub = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'move_opportunity', params: { opportunityId: deal.id, stageId: lead.id } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(hub.status).toBe(200)
    expect(sent.map((e) => [e.triggerType, e.stageId])).toEqual([
      ['deal_stage_changed', offer.id],
      ['deal_stage_changed', closing.id],
      ['deal_stage_changed', lead.id],
    ])
  })
})

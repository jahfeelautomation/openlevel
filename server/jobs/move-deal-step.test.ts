import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, test } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowRunsRepo, claimDueRun } from '../repos/workflow-runs-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { dispatchWorkflowEvent } from './workflow-dispatcher'
import { resumeDueRuns } from './workflow-runner'

// The "Move a deal" automation step: it moves the run contact's one open deal in the
// chosen stage's pipeline into that stage. Same database as production (PGlite), real
// runner and repos.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const HOUR = 60 * 60_000
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const moveTo = (stageId: unknown): WorkflowActionInput => ({
  type: 'move_deal' as WorkflowActionInput['type'],
  config: { stageId },
})

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ('loc_other','Other','other')", [loc])
  await db.query(
    `INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Derek Lane'), ('c_two',$2,'Tara Two'),
       ('c_other','loc_other','Olive')`,
    [contactId, loc],
  )
  await db.query(
    `INSERT INTO pipelines (id, location_id, name) VALUES ('p_sales',$1,'Sales'), ('p_rent',$1,'Rentals'),
       ('p_o','loc_other','Theirs')`,
    [loc],
  )
  await db.query(
    `INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES
       ('s_new',$1,'p_sales','New',0), ('s_quoted',$1,'p_sales','Quoted',1),
       ('r_new',$1,'p_rent','Inquiry',0), ('r_signed',$1,'p_rent','Signed',1),
       ('o_new','loc_other','p_o','Theirs new',0), ('o_done','loc_other','p_o','Theirs done',1)`,
    [loc],
  )
  await db.query(
    `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name) VALUES
       ('d1',$1,'p_sales','s_new',$2,'Kitchen remodel'),
       ('d_two',$1,'p_sales','s_new','c_two','Tara deck'),
       ('d_o','loc_other','p_o','o_new','c_other','Their deal')`,
    [loc, contactId],
  )
  const addWorkflow = async (
    steps: WorkflowActionInput[],
    triggerType: 'contact_created' | 'deal_stage_changed' = 'contact_created',
    triggerConfig: Record<string, unknown> = {},
  ) => {
    const repo = new WorkflowsRepo(db, loc)
    const wf = await repo.create({ name: 'Wf', triggerType, triggerConfig })
    await repo.update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, steps)
    return wf.id
  }
  return { db, addWorkflow }
}

const event = { locationId: loc, triggerType: 'contact_created' as const, contactId }
const stageOf = async (db: Database, id: string) =>
  (await db.query<{ stage_id: string }>('SELECT stage_id FROM opportunities WHERE id = $1', [id]))[0]?.stage_id
const movesOf = async (db: Database, id: string) =>
  db.query<{ stage_id: string; source: string }>(
    'SELECT stage_id, source FROM opportunity_stage_moves WHERE opportunity_id = $1',
    [id],
  )
const stepsOf = async (db: Database) => {
  const [run] = await db.query<{ steps: { type: string; status: string; detail: string }[] }>(
    'SELECT steps FROM workflow_runs ORDER BY started_at LIMIT 1',
  )
  return run?.steps ?? []
}

describe('Move a deal step', () => {
  test("moves the run contact's open deal into the stage and leaves other contacts' deals", async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_quoted')
    expect(await stageOf(db, 'd_two')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({
      type: 'move_deal',
      status: 'done',
      detail: 'Moved deal "Kitchen remodel" to Quoted',
    })
  })

  test('the move is kept in the deal history as made by an automation', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await movesOf(db, 'd1')).toEqual([{ stage_id: 's_quoted', source: 'automation' }])
  })

  test('a deal already in the stage is left as it is, and the run says so', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_new')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect(await movesOf(db, 'd1')).toEqual([])
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'done', detail: 'Deal "Kitchen remodel" is already in New' })
  })

  test('with no open deal in that pipeline, the step is skipped and moves nothing', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('r_signed')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No open deal in Rentals to move' })
  })

  test('a deal that is won, lost or abandoned is not moved', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("UPDATE opportunities SET status = 'won' WHERE id = 'd1'")
    await addWorkflow([moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No open deal in Sales to move' })
  })

  test('with more than one open deal in that pipeline, none is moved and the run says how many', async () => {
    const { db, addWorkflow } = await setup()
    await db.query(
      "INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name) VALUES ('d2',$1,'p_sales','s_new',$2,'Bath')",
      [loc, contactId],
    )
    await addWorkflow([moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect(await stageOf(db, 'd2')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({
      status: 'skipped',
      detail: '2 open deals in Sales, so none was moved',
    })
  })

  test('is skipped, moving nothing, when no stage is set', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No stage configured' })
  })

  test('is skipped when the stage was removed or belongs to another location', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('gone'), moveTo('o_done')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect(await stageOf(db, 'd_o')).toBe('o_new')
    expect((await stepsOf(db)).map((s) => [s.status, s.detail])).toEqual([
      ['skipped', 'The stage was removed'],
      ['skipped', 'The stage was removed'],
    ])
  })

  test('is skipped when the run has no contact', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, { ...event, contactId: null }, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No contact whose deal to move' })
  })

  test('the database refuses a deal in another location, or a stage outside the deal pipeline', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([{ type: 'wait', config: { minutes: 30 } }, moveTo('s_quoted'), moveTo('s_quoted'), moveTo('s_quoted')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    // A stage saved in this location but on the other location's pipeline, so only the deal's own
    // location keeps its deal from moving.
    await db.query(
      "INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('x_mixed',$1,'p_o','Mixed',2)",
      [loc],
    )
    const repo = new WorkflowRunsRepo(db, loc)
    const claimed = await claimDueRun(db, { now: at(HOUR)(), token: 'w2', claimExpiresAt: at(2 * HOUR)() })
    expect(claimed?.position).toBe(1)
    const step = { position: 1, type: 'move_deal', status: 'done' as const, detail: 'x' }
    const runId = claimed!.run.id
    expect(
      await repo.advance({ runId, token: 'w2', position: 1 }, step, { kind: 'move_deal', dealId: 'd_o', stageId: 'o_done' }, at(2 * HOUR)()),
    ).toBeDefined()
    expect(
      await repo.advance({ runId, token: 'w2', position: 2 }, { ...step, position: 2 }, { kind: 'move_deal', dealId: 'd1', stageId: 'r_signed' }, at(2 * HOUR)()),
    ).toBeDefined()
    expect(
      await repo.advance({ runId, token: 'w2', position: 3 }, { ...step, position: 3 }, { kind: 'move_deal', dealId: 'd_o', stageId: 'x_mixed' }, at(2 * HOUR)()),
    ).toBeDefined()
    expect(await stageOf(db, 'd_o')).toBe('o_new')
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect(await movesOf(db, 'd_o')).toEqual([])
    expect(await movesOf(db, 'd1')).toEqual([])
  })

  test('a deal closed after the step was planned is not moved', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    let closed = false
    const racing: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        if (!closed && /UPDATE opportunities/.test(sql)) {
          closed = true
          await db.query("UPDATE opportunities SET status = 'won' WHERE id = 'd1'")
        }
        return db.query<T>(sql, params)
      },
    }
    await dispatchWorkflowEvent({ db: racing, now: at(0) }, event, { eventKey: 'job-1' })
    expect(closed).toBe(true)
    expect(await stageOf(db, 'd1')).toBe('s_new')
    expect(await movesOf(db, 'd1')).toEqual([])
  })

  test('a worker that lost its claim cannot move the deal', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    let stolen = false
    const slow: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        if (!stolen && /UPDATE opportunities/.test(sql)) {
          stolen = true
          await claimDueRun(db, { now: at(HOUR)(), token: 'new-worker', claimExpiresAt: at(2 * HOUR)() })
        }
        return db.query<T>(sql, params)
      },
    }
    await dispatchWorkflowEvent({ db: slow, now: at(0) }, event)
    expect(stolen).toBe(true)
    expect(await stageOf(db, 'd1')).toBe('s_new')

    // The worker that took over moves it, once.
    await resumeDueRuns({ db, now: at(3 * HOUR) })
    expect(await stageOf(db, 'd1')).toBe('s_quoted')
    expect(await movesOf(db, 'd1')).toHaveLength(1)
  })

  test('moving a deal starts no "Deal moved to a stage" automation', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([moveTo('s_quoted')])
    const onMove = await addWorkflow([{ type: 'add_tag', config: { tag: 'x' } }], 'deal_stage_changed', {
      stageId: 's_quoted',
    })
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await stageOf(db, 'd1')).toBe('s_quoted')
    const runs = await db.query('SELECT id FROM workflow_runs WHERE workflow_id=$1', [onMove])
    expect(runs).toHaveLength(0)
  })
})

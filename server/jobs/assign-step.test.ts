import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, test } from 'vitest'
import type { Database } from '../db/database'
import type { Alert } from '../notifications/deliver'
import { PgliteDatabase } from '../db/pglite-database'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowRunsRepo, claimDueRun } from '../repos/workflow-runs-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { dispatchWorkflowEvent } from './workflow-dispatcher'
import { resumeDueRuns } from './workflow-runner'

// The "Assign someone" automation step: it makes a person on this location's team the owner
// of the run's contact. Same database as production (PGlite), real runner and repos.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const HOUR = 60 * 60_000
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const assignTo = (operatorId: unknown): WorkflowActionInput => ({
  type: 'assign_owner' as WorkflowActionInput['type'],
  config: { operatorId },
})

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ('loc_other','Other','other')", [loc])
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_zoe','zoe@example.invalid','Zoe Park','owner','x'),
       ('op_al','al@example.invalid','Al Diaz','member','x'),
       ('op_none','none@example.invalid',NULL,'member','x'),
       ('op_out','out@example.invalid','Olga Out','owner','x')`,
  )
  await db.query(
    `INSERT INTO operator_locations (operator_id, location_id) VALUES
       ('op_zoe',$1), ('op_al',$1), ('op_none',$1), ('op_out','loc_other')`,
    [loc],
  )
  await db.query(
    `INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Derek Lane'), ('c_two',$2,'Tara Two'),
       ('c_other','loc_other','Olive')`,
    [contactId, loc],
  )
  const addWorkflow = async (steps: WorkflowActionInput[]) => {
    const repo = new WorkflowsRepo(db, loc)
    const wf = await repo.create({ name: 'Wf', triggerType: 'contact_created', triggerConfig: {} })
    await repo.update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, steps)
    return wf.id
  }
  return { db, addWorkflow }
}

const event = { locationId: loc, triggerType: 'contact_created' as const, contactId }
const ownerOf = async (db: Database, id: string) =>
  (await db.query<{ owner_id: string | null }>('SELECT owner_id FROM contacts WHERE id = $1', [id]))[0]?.owner_id
const stepsOf = async (db: Database) => {
  const [run] = await db.query<{ steps: { type: string; status: string; detail: string }[] }>(
    'SELECT steps FROM workflow_runs ORDER BY started_at LIMIT 1',
  )
  return run?.steps ?? []
}

describe('Assign someone step', () => {
  test('tells the person who was given the contact, and not again when it is already theirs', async () => {
    const { db, addWorkflow } = await setup()
    const alerts: Alert[] = []
    await addWorkflow([assignTo('op_zoe'), assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0), notify: async (a) => void alerts.push(a) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_zoe')
    expect(alerts).toMatchObject([{
      locationId: loc, kind: 'assigned', onlyTo: ['op_zoe'], title: 'An automation assigned you a contact',
      body: 'Derek Lane', target: { screen: 'contact', id: contactId },
    }])
    expect(alerts[0]!.actorId).toBeUndefined()
  })

  test("makes the person the owner of the run's contact and leaves other contacts", async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_zoe')
    expect(await ownerOf(db, 'c_two')).toBeNull()
    expect((await stepsOf(db))[0]).toMatchObject({ type: 'assign_owner', status: 'done', detail: 'Assigned to Zoe Park' })
  })

  test('replaces an earlier owner and the run names who was replaced', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("UPDATE contacts SET owner_id = 'op_al' WHERE id = $1", [contactId])
    await addWorkflow([assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_zoe')
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'done', detail: 'Assigned to Zoe Park, replacing Al Diaz' })
  })

  test('a contact already owned by that person is left as it is, and the run says so', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("UPDATE contacts SET owner_id = 'op_zoe', updated_at = '2020-01-01' WHERE id = $1", [contactId])
    await addWorkflow([assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_zoe')
    const [row] = await db.query<{ updated_at: Date }>('SELECT updated_at FROM contacts WHERE id = $1', [contactId])
    expect(new Date(row!.updated_at).getUTCFullYear()).toBe(2020)
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'done', detail: 'Already owned by Zoe Park' })
  })

  test('a person with no name is called a team member with no name', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_none')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_none')
    expect((await stepsOf(db))[0]).toMatchObject({ detail: 'Assigned to a team member with no name' })
  })

  test('is skipped, changing nothing, when no person is picked', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo(''), assignTo(42)])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBeNull()
    expect((await stepsOf(db)).map((s) => [s.status, s.detail])).toEqual([
      ['skipped', 'No person picked'],
      ['skipped', 'No person picked'],
    ])
  })

  test('is skipped when the person is not on this team, or no longer exists', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("UPDATE contacts SET owner_id = 'op_al' WHERE id = $1", [contactId])
    await addWorkflow([assignTo('op_out'), assignTo('nobody')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_al')
    expect((await stepsOf(db)).map((s) => [s.status, s.detail])).toEqual([
      ['skipped', 'That person is no longer on this team'],
      ['skipped', 'That person is no longer on this team'],
    ])
  })

  test('is skipped when the run has no contact', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, { ...event, contactId: null }, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBeNull()
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No contact to assign' })
  })

  test("a run naming another location's contact is skipped and that contact keeps its owner", async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, { ...event, contactId: 'c_other' }, { eventKey: 'job-1' })
    expect(await ownerOf(db, 'c_other')).toBeNull()
    expect((await stepsOf(db))[0]).toMatchObject({ status: 'skipped', detail: 'No contact to assign' })
  })

  test('a later step sees the owner an earlier step set', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe'), assignTo('op_zoe'), assignTo('op_al')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await ownerOf(db, contactId)).toBe('op_al')
    expect((await stepsOf(db)).map((s) => s.detail)).toEqual([
      'Assigned to Zoe Park',
      'Already owned by Zoe Park',
      'Assigned to Al Diaz, replacing Zoe Park',
    ])
  })

  test('the database refuses a contact in another location, or a person not on its team', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([{ type: 'wait', config: { minutes: 30 } }, assignTo('op_zoe'), assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const repo = new WorkflowRunsRepo(db, loc)
    const claimed = await claimDueRun(db, { now: at(HOUR)(), token: 'w2', claimExpiresAt: at(2 * HOUR)() })
    expect(claimed?.position).toBe(1)
    const runId = claimed!.run.id
    const step = { position: 1, type: 'assign_owner', status: 'done' as const, detail: 'x' }
    // Another location's contact, with a person on this run's team: only the contact's own location stops it.
    expect(
      await repo.advance({ runId, token: 'w2', position: 1 }, step, { kind: 'assign_owner', contactId: 'c_other', operatorId: 'op_zoe' }, at(2 * HOUR)()),
    ).toBeDefined()
    // This location's contact, with a person who has no access to it.
    expect(
      await repo.advance({ runId, token: 'w2', position: 2 }, { ...step, position: 2 }, { kind: 'assign_owner', contactId, operatorId: 'op_out' }, at(2 * HOUR)()),
    ).toBeDefined()
    expect(await ownerOf(db, 'c_other')).toBeNull()
    expect(await ownerOf(db, contactId)).toBeNull()
  })

  test('saving the same owner again leaves the contact untouched', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("UPDATE contacts SET owner_id = 'op_zoe', updated_at = '2020-01-01' WHERE id = $1", [contactId])
    await addWorkflow([{ type: 'wait', config: { minutes: 30 } }, assignTo('op_zoe')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const claimed = await claimDueRun(db, { now: at(HOUR)(), token: 'w2', claimExpiresAt: at(2 * HOUR)() })
    const step = { position: 1, type: 'assign_owner', status: 'done' as const, detail: 'x' }
    expect(
      await new WorkflowRunsRepo(db, loc).advance({ runId: claimed!.run.id, token: 'w2', position: 1 }, step, { kind: 'assign_owner', contactId, operatorId: 'op_zoe' }, at(2 * HOUR)()),
    ).toBeDefined()
    const [row] = await db.query<{ updated_at: Date }>('SELECT updated_at FROM contacts WHERE id = $1', [contactId])
    expect(new Date(row!.updated_at).getUTCFullYear()).toBe(2020)
  })

  test('a person removed from the team after the step was planned is not made owner', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe')])
    let removed = false
    const racing: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        if (!removed && /UPDATE contacts SET owner_id/.test(sql)) {
          removed = true
          await db.query("DELETE FROM operator_locations WHERE operator_id = 'op_zoe'")
        }
        return db.query<T>(sql, params)
      },
    }
    await dispatchWorkflowEvent({ db: racing, now: at(0) }, event, { eventKey: 'job-1' })
    expect(removed).toBe(true)
    expect(await ownerOf(db, contactId)).toBeNull()
  })

  test('a worker that lost its claim cannot assign the contact', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([assignTo('op_zoe')])
    let stolen = false
    const slow: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        if (!stolen && /UPDATE contacts SET owner_id/.test(sql)) {
          stolen = true
          await claimDueRun(db, { now: at(HOUR)(), token: 'new-worker', claimExpiresAt: at(2 * HOUR)() })
        }
        return db.query<T>(sql, params)
      },
    }
    await dispatchWorkflowEvent({ db: slow, now: at(0) }, event)
    expect(stolen).toBe(true)
    expect(await ownerOf(db, contactId)).toBeNull()

    // The worker that took over assigns it.
    await resumeDueRuns({ db, now: at(3 * HOUR) })
    expect(await ownerOf(db, contactId)).toBe('op_zoe')
  })
})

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
import { resumeDueRuns, runWorkflow } from './workflow-runner'

// The "Remove a tag" automation step: it takes one tag off the run's contact.
// Same database as production (PGlite), real runner and repos.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const HOUR = 60 * 60_000
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const untag = (tag: unknown): WorkflowActionInput => ({
  type: 'remove_tag' as WorkflowActionInput['type'],
  config: { tag },
})
const tag = (name: string): WorkflowActionInput => ({ type: 'add_tag', config: { tag: name } })

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ('loc_other','Other','other')", [loc])
  await db.query("INSERT INTO contacts (id, location_id, name, tags) VALUES ($1,$2,'Derek Lane',ARRAY['lead','vip'])", [
    contactId,
    loc,
  ])
  await db.query("INSERT INTO contacts (id, location_id, name, tags) VALUES ('c_other','loc_other','Olive',ARRAY['lead'])")
  const addWorkflow = async (steps: WorkflowActionInput[], triggerType: 'contact_created' | 'tag_added' = 'contact_created') => {
    const repo = new WorkflowsRepo(db, loc)
    const wf = await repo.create({ name: 'Wf', triggerType })
    await repo.update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, steps)
    return wf.id
  }
  return { db, addWorkflow }
}

const event = { locationId: loc, triggerType: 'contact_created' as const, contactId }
const tagsOf = async (db: Database, id = contactId) =>
  (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id = $1', [id]))[0]?.tags ?? []
const stepsOf = async (db: Database) => {
  const [run] = await db.query<{ steps: { type: string; status: string; detail: string }[] }>(
    'SELECT steps FROM workflow_runs ORDER BY started_at LIMIT 1',
  )
  return run?.steps ?? []
}

describe('Remove a tag step', () => {
  test('takes the tag off the run contact and leaves its other tags', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('lead')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['vip'])
    expect((await stepsOf(db))[0]).toMatchObject({ type: 'remove_tag', status: 'done', detail: 'Removed tag "lead"' })
  })

  test('a tag the contact does not have changes nothing, and the run says so', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('customer'), tag('after')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['lead', 'vip', 'after'])
    const steps = await stepsOf(db)
    expect(steps[0]).toMatchObject({ type: 'remove_tag', status: 'done', detail: 'No "customer" tag to remove' })
    expect(steps[1]).toMatchObject({ status: 'done' })
  })

  test('the tag must match exactly, the same way it was added', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('Lead')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['lead', 'vip'])
  })

  test('an added tag can be removed later in the same run', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('trial'), { type: 'wait', config: { minutes: 30 } }, untag('trial')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['lead', 'vip', 'trial'])
    await resumeDueRuns({ db, now: at(HOUR) })
    expect(await tagsOf(db)).toEqual(['lead', 'vip'])
  })

  test('a tag added by an earlier step with no wait between is removed, and the run says so', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('trial'), untag('trial')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['lead', 'vip'])
    expect((await stepsOf(db)).map((s) => s.detail)).toEqual(['Added tag "trial"', 'Removed tag "trial"'])
  })

  test('removing the same tag twice says the second time there was nothing to remove', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('lead'), untag('lead')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['vip'])
    expect((await stepsOf(db)).map((s) => s.detail)).toEqual(['Removed tag "lead"', 'No "lead" tag to remove'])
  })

  test('is skipped, changing nothing, when no tag is set', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('   '), untag(undefined), tag('after')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tagsOf(db)).toEqual(['lead', 'vip', 'after'])
    const steps = await stepsOf(db)
    expect(steps.map((s) => s.status)).toEqual(['skipped', 'skipped', 'done'])
    expect(steps[0]!.detail).toBe('No tag configured')
  })

  test('is skipped when the run has no contact', async () => {
    const { db, addWorkflow } = await setup()
    const wf = await addWorkflow([untag('lead')])
    const run = await runWorkflow({ db, now: at(0) }, { locationId: loc, workflowId: wf, contactId: null, triggerType: 'contact_created' })
    expect(run.status).toBe('completed')
    expect((await stepsOf(db))[0]).toMatchObject({ type: 'remove_tag', status: 'skipped' })
    expect(await tagsOf(db, 'c_other')).toEqual(['lead'])
  })

  test('the database refuses to change a contact in another location', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([{ type: 'wait', config: { minutes: 30 } }, untag('lead')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const claimed = await claimDueRun(db, { now: at(HOUR)(), token: 'w2', claimExpiresAt: at(2 * HOUR)() })
    expect(claimed?.position).toBe(1)
    const saved = await new WorkflowRunsRepo(db, loc).advance(
      { runId: claimed!.run.id, token: 'w2', position: 1 },
      { position: 1, type: 'remove_tag', status: 'done', detail: 'x' },
      { kind: 'remove_tag', contactId: 'c_other', tag: 'lead' },
      at(2 * HOUR)(),
    )
    expect(saved).toBeDefined()
    expect(await tagsOf(db, 'c_other')).toEqual(['lead'])
  })

  test('a worker that lost its claim cannot remove the tag', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('one'), untag('lead')])
    let stolen = false
    const slow: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        const rows = await db.query<T>(sql, params)
        if (!stolen && /UPDATE contacts/.test(sql)) {
          stolen = true
          await claimDueRun(db, { now: at(HOUR)(), token: 'new-worker', claimExpiresAt: at(2 * HOUR)() })
        }
        return rows
      },
    }
    await dispatchWorkflowEvent({ db: slow, now: at(0) }, event)
    expect(stolen).toBe(true)
    expect(await tagsOf(db)).toEqual(['lead', 'vip', 'one'])

    // The worker that took over removes it.
    await resumeDueRuns({ db, now: at(3 * HOUR) })
    expect(await tagsOf(db)).toEqual(['vip', 'one'])
  })

  test('removing a tag starts no automation', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([untag('lead')])
    const onTag = await addWorkflow([tag('x')], 'tag_added')
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const runs = await db.query('SELECT id FROM workflow_runs WHERE workflow_id=$1', [onTag])
    expect(runs).toHaveLength(0)
  })
})

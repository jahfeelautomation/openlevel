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

// The "Create a task" automation step: it makes one open follow-up task for the
// run's contact. Same database as production (PGlite), real runner and repos.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const task = (title: unknown, dueInDays?: unknown): WorkflowActionInput => ({
  type: 'create_task' as WorkflowActionInput['type'],
  config: dueInDays === undefined ? { title } : { title, dueInDays },
})
const tag = (name: string): WorkflowActionInput => ({ type: 'add_tag', config: { tag: name } })

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ('loc_other','Other','other')", [loc])
  await db.query(
    "INSERT INTO contacts (id, location_id, name, first_name) VALUES ($1,$2,'Derek Lane','Derek')",
    [contactId, loc],
  )
  await db.query(
    "INSERT INTO contacts (id, location_id, name, first_name) VALUES ('c_other','loc_other','Olive','Olive')",
  )
  const addWorkflow = async (
    steps: WorkflowActionInput[],
    triggerType: 'contact_created' | 'task_completed' = 'contact_created',
  ) => {
    const repo = new WorkflowsRepo(db, loc)
    const wf = await repo.create({ name: 'Wf', triggerType })
    await repo.update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, steps)
    return wf.id
  }
  return { db, addWorkflow }
}

const event = { locationId: loc, triggerType: 'contact_created' as const, contactId }

interface TaskRow {
  location_id: string
  contact_id: string
  title: string
  due_at: Date | string | null
  completed_at: Date | string | null
}
const tasksOf = (db: Database) =>
  db.query<TaskRow>('SELECT location_id, contact_id, title, due_at, completed_at FROM contact_tasks ORDER BY created_at')
const stepsOf = async (db: Database) => {
  const [run] = await db.query<{ steps: { type: string; status: string; detail: string }[] }>(
    'SELECT steps FROM workflow_runs ORDER BY started_at LIMIT 1',
  )
  return run?.steps ?? []
}
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString())

/** The statement commits, then the process dies before seeing the reply. */
class DiesAfter implements Database {
  private dead = false
  constructor(
    private inner: Database,
    private pattern: RegExp,
  ) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (this.dead) throw new Error('process is gone')
    const rows = await this.inner.query<T>(sql, params)
    if (this.pattern.test(sql)) {
      this.dead = true
      throw new Error('process died')
    }
    return rows
  }
}

describe('Create a task step', () => {
  test('makes one open task for the run contact, with merge fields and a due date', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('Call {{first_name}} back', 2)])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })

    const tasks = await tasksOf(db)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ location_id: loc, contact_id: contactId, title: 'Call Derek back' })
    expect(tasks[0]!.completed_at).toBeNull()
    expect(iso(tasks[0]!.due_at)).toBe(new Date(T0 + 2 * DAY).toISOString())
    const [step] = await stepsOf(db)
    expect(step).toMatchObject({ type: 'create_task', status: 'done' })
    expect(step!.detail).toContain('Call Derek back')
  })

  test('for a contact saved with only a full name, first and last name come from it', async () => {
    const { db, addWorkflow } = await setup()
    await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c_nina',$1,'Nina Proofstep')", [loc])
    await addWorkflow([task('Call {{first_name}} ({{last_name}}) back')])
    await dispatchWorkflowEvent({ db, now: at(0) }, { ...event, contactId: 'c_nina' }, { eventKey: 'job-1' })
    expect((await tasksOf(db)).map((t) => t.title)).toEqual(['Call Nina (Proofstep) back'])
  })

  test('with no due date set, the task has no due date', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('Send the welcome pack')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const tasks = await tasksOf(db)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.due_at).toBeNull()
  })

  test('a due date that is not a whole number of days from 1 to 365 is left off', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('A', 0), task('B', -3), task('C', 1.5), task('D', 'soon'), task('E', 400)])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const tasks = await tasksOf(db)
    expect(tasks.map((t) => [t.title, t.due_at])).toEqual([
      ['A', null],
      ['B', null],
      ['C', null],
      ['D', null],
      ['E', null],
    ])
  })

  test('is skipped, making nothing, when no title is set', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('   '), task(undefined), tag('after')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tasksOf(db)).toHaveLength(0)
    const steps = await stepsOf(db)
    expect(steps.map((s) => s.status)).toEqual(['skipped', 'skipped', 'done'])
    // Recent runs tells the person why, so they know to fix the automation.
    expect(steps.slice(0, 2).map((s) => s.detail)).toEqual(['No task title configured', 'No task title configured'])
  })

  test('is skipped when the run has no contact', async () => {
    const { db, addWorkflow } = await setup()
    const wf = await addWorkflow([task('Call back')])
    const run = await runWorkflow({ db, now: at(0) }, { locationId: loc, workflowId: wf, contactId: null, triggerType: 'contact_created' })
    expect(run.status).toBe('completed')
    expect(await tasksOf(db)).toHaveLength(0)
    expect((await stepsOf(db))[0]).toMatchObject({ type: 'create_task', status: 'skipped' })
  })

  test('never makes a task for a contact in another location', async () => {
    const { db, addWorkflow } = await setup()
    const wf = await addWorkflow([task('Call back')])
    await runWorkflow({ db, now: at(0) }, { locationId: loc, workflowId: wf, contactId: 'c_other', triggerType: 'contact_created' })
    expect(await tasksOf(db)).toHaveLength(0)
  })

  test('the database refuses to add the task for a contact in another location', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([{ type: 'wait', config: { minutes: 30 } }, task('Call back')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    const claimed = await claimDueRun(db, { now: at(HOUR)(), token: 'w2', claimExpiresAt: at(2 * HOUR)() })
    expect(claimed?.position).toBe(1)
    // Even if a step were planned for another location's contact, the save adds no task.
    const saved = await new WorkflowRunsRepo(db, loc).advance(
      { runId: claimed!.run.id, token: 'w2', position: 1 },
      { position: 1, type: 'create_task', status: 'done', detail: 'x' },
      { kind: 'create_task', contactId: 'c_other', title: 'Call back', dueAt: null },
      at(2 * HOUR)(),
    )
    expect(saved).toBeDefined()
    expect(await tasksOf(db)).toHaveLength(0)
  })

  test('a crash right after the step is saved does not make a second task', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('Call back'), tag('after')])
    const dying = new DiesAfter(db, /INSERT INTO contact_tasks/)
    await dispatchWorkflowEvent({ db: dying, now: at(0) }, event, { eventKey: 'job-1' }).catch(() => {})
    expect(await tasksOf(db)).toHaveLength(1)

    await resumeDueRuns({ db, now: at(HOUR) })
    expect(await tasksOf(db)).toHaveLength(1)
    const [run] = await db.query<{ status: string }>('SELECT status FROM workflow_runs')
    expect(run?.status).toBe('completed')
  })

  test('a worker that lost its claim cannot make the task', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('one'), task('Call back')])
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
    expect(await tasksOf(db)).toHaveLength(0)

    // The worker that took over makes it, once.
    await resumeDueRuns({ db, now: at(3 * HOUR) })
    expect(await tasksOf(db)).toHaveLength(1)
  })

  test('the task it makes is open, so it starts no "Task completed" automation', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([task('Call back')])
    const onDone = await addWorkflow([tag('done')], 'task_completed')
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await tasksOf(db)).toHaveLength(1)
    const runs = await db.query('SELECT id FROM workflow_runs WHERE workflow_id=$1', [onDone])
    expect(runs).toHaveLength(0)
  })
})

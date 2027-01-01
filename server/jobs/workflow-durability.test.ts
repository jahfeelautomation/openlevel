import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import type { PgBoss } from 'pg-boss'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowRunsRepo, claimDueRun } from '../repos/workflow-runs-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { enqueueWorkflowEvent, registerWorkflowDispatchWorker } from './boss'
import { dispatchWorkflowEvent } from './workflow-dispatcher'
import { MAX_ATTEMPTS, resumeDueRuns, runWorkflow } from './workflow-runner'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const MIN = 60_000
const HOUR = 60 * MIN
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const tag = (name: string): WorkflowActionInput => ({ type: 'add_tag', config: { tag: name } })
const sms = (body: string): WorkflowActionInput => ({ type: 'send_sms', config: { body } })
const wait30: WorkflowActionInput = { type: 'wait', config: { minutes: 30 } }

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test')", [loc])
  await db.query(
    "INSERT INTO contacts (id, location_id, name, first_name) VALUES ($1,$2,'Derek','Derek')",
    [contactId, loc],
  )
  const addWorkflow = async (steps: WorkflowActionInput[], status: 'live' | 'draft' = 'live') => {
    const repo = new WorkflowsRepo(db, loc)
    const wf = await repo.create({ name: 'Wf', triggerType: 'contact_created' })
    if (status === 'live') await repo.update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, steps)
    return wf.id
  }
  return { pg, db, addWorkflow }
}

const event = { locationId: loc, triggerType: 'contact_created' as const, contactId }
const manual = (workflowId: string) => ({
  locationId: loc,
  workflowId,
  contactId,
  triggerType: 'contact_created',
})

async function tagsOf(db: Database) {
  const [c] = await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [contactId])
  return c?.tags ?? []
}
async function activityCount(db: Database) {
  const rows = await db.query("SELECT id FROM timeline_events WHERE type='automation_action'")
  return rows.length
}
const getRun = (db: Database, id: string) => new WorkflowRunsRepo(db, loc).get(id)

/** The statement commits, then the process dies before seeing the reply: the
 *  worst moment to crash. Every later query from this "process" fails too. */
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

class FailedJob extends Error {
  constructor(readonly job: { id: string; data: object }) {
    super('job failed')
  }
}

/** Stands in for pg-boss. Every job sent gets a new ID, as in the real queue. */
async function fakeQueue(db: Database) {
  let jobs: { id: string; data: object }[] = []
  let sent = 0
  let handler: (jobs: { id: string; data: object }[]) => Promise<void> = async () => {}
  const queue = {
    send: async (_queue: string, data: object) => {
      jobs.push({ id: `job-${++sent}`, data: structuredClone(data) })
      return `job-${sent}`
    },
    work: async (_queue: string, _opts: unknown, h: typeof handler) => {
      handler = h
      return 'worker'
    },
    notifyWorker: () => {},
  } as unknown as PgBoss
  await registerWorkflowDispatchWorker(queue, { db, now: at(0) })
  const deliver = async () => {
    const batch = jobs
    jobs = []
    for (const job of batch) {
      await handler([job]).catch(() => {
        throw new FailedJob(job)
      })
    }
    return batch
  }
  return { queue, deliver }
}

/** Rejects matching statements without running them, for the first `times` hits. */
class Rejects implements Database {
  constructor(
    private inner: Database,
    private pattern: RegExp,
    private times = Infinity,
  ) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (this.times > 0 && this.pattern.test(sql)) {
      this.times--
      throw new Error('database hiccup')
    }
    return this.inner.query<T>(sql, params)
  }
}

describe('waits', () => {
  test('a wait is resumed from the database alone, and not before it is due', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('before'), wait30, tag('after')])
    const [run] = await dispatchWorkflowEvent({ db, now: at(0) }, event)
    expect(run!.status).toBe('waiting')

    await resumeDueRuns({ db, now: at(30 * MIN - 1) })
    expect(await tagsOf(db)).toEqual(['before'])

    await resumeDueRuns({ db, now: at(30 * MIN) })
    expect(await tagsOf(db)).toEqual(['before', 'after'])
    expect((await getRun(db, run!.id))?.status).toBe('completed')
  })

  test('overlapping sweeps run the remaining steps once', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([wait30, sms('hi')])
    const [run] = await dispatchWorkflowEvent({ db, now: at(0) }, event)

    await Promise.all([1, 2, 3].map(() => resumeDueRuns({ db, now: at(HOUR) })))

    expect(await activityCount(db)).toBe(1)
    expect((await getRun(db, run!.id))?.steps).toHaveLength(2)
  })

  test('editing the steps during a wait does not change a run already in progress', async () => {
    const { db, addWorkflow } = await setup()
    const id = await addWorkflow([tag('one'), wait30, tag('two')])
    const [run] = await dispatchWorkflowEvent({ db, now: at(0) }, event)
    await new WorkflowActionsRepo(db, loc).replaceAll(id, [tag('x'), tag('y'), tag('z'), tag('q')])

    await resumeDueRuns({ db, now: at(HOUR) })

    expect(await tagsOf(db)).toEqual(['one', 'two'])
    expect((await getRun(db, run!.id))?.status).toBe('completed')
  })
})

describe('pausing', () => {
  test('a paused automation holds its waiting run until it is turned back on', async () => {
    const { db, addWorkflow } = await setup()
    const id = await addWorkflow([wait30, tag('after')])
    const [run] = await dispatchWorkflowEvent({ db, now: at(0) }, event)
    await new WorkflowsRepo(db, loc).update(id, { status: 'draft' })

    // Checked directly first: if a paused run could be claimed, a sweep would
    // claim it and let go of it forever.
    const claim = { now: at(HOUR)(), token: 'sweep', claimExpiresAt: at(2 * HOUR)() }
    expect(await claimDueRun(db, claim)).toBeUndefined()
    await resumeDueRuns({ db, now: at(HOUR) })
    expect(await tagsOf(db)).toEqual([])
    expect((await getRun(db, run!.id))?.status).toBe('waiting')

    await new WorkflowsRepo(db, loc).update(id, { status: 'live' })
    await resumeDueRuns({ db, now: at(HOUR) })
    expect(await tagsOf(db)).toEqual(['after'])
    expect((await getRun(db, run!.id))?.status).toBe('completed')
  })

  test('pausing between two steps stops before the second one', async () => {
    const { db, addWorkflow } = await setup()
    const id = await addWorkflow([tag('first'), tag('second')])
    // Pause the automation the moment the first tag has been written.
    const pausing: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        const rows = await db.query<T>(sql, params)
        if (/UPDATE contacts/.test(sql)) await db.query("UPDATE workflows SET status='draft' WHERE id=$1", [id])
        return rows
      },
    }
    const [run] = await dispatchWorkflowEvent({ db: pausing, now: at(0) }, event)
    expect(await tagsOf(db)).toEqual(['first'])
    expect(run!.status).toBe('waiting')

    await new WorkflowsRepo(db, loc).update(id, { status: 'live' })
    await resumeDueRuns({ db, now: at(1000) })
    expect(await tagsOf(db)).toEqual(['first', 'second'])
  })

  test('pausing right before a wait does not start the wait', async () => {
    const { db, addWorkflow } = await setup()
    const id = await addWorkflow([tag('first'), wait30, tag('after')])
    const pausing: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        const rows = await db.query<T>(sql, params)
        if (/UPDATE contacts/.test(sql)) await db.query("UPDATE workflows SET status='draft' WHERE id=$1", [id])
        return rows
      },
    }
    const [run] = await dispatchWorkflowEvent({ db: pausing, now: at(0) }, event)
    expect(run!.status).toBe('waiting')
    expect(run!.steps.map((s) => s.type)).toEqual(['add_tag'])

    // Back on an hour later, the full 30 minutes starts then.
    await new WorkflowsRepo(db, loc).update(id, { status: 'live' })
    await resumeDueRuns({ db, now: at(HOUR) })
    expect((await getRun(db, run!.id))?.steps.map((s) => s.type)).toEqual(['add_tag', 'wait'])
    expect(await tagsOf(db)).toEqual(['first'])
    await resumeDueRuns({ db, now: at(HOUR + 30 * MIN) })
    expect(await tagsOf(db)).toEqual(['first', 'after'])
  })

  test('a manual test of a draft still finishes after its wait', async () => {
    const { db, addWorkflow } = await setup()
    const id = await addWorkflow([wait30, tag('after')], 'draft')
    const run = await runWorkflow({ db, now: at(0) }, manual(id))

    await resumeDueRuns({ db, now: at(HOUR) })

    expect(await tagsOf(db)).toEqual(['after'])
    expect((await getRun(db, run.id))?.status).toBe('completed')
  })
})

describe('retries', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // errors here are deliberate
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('the queue worker runs a redelivered job once, and a new job again', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('hi')])
    let deliver: (jobs: { id: string; data: typeof event }[]) => Promise<void> = async () => {}
    const boss = {
      work: async (_queue: string, _opts: unknown, handler: typeof deliver) => {
        deliver = handler
        return 'worker'
      },
      notifyWorker: () => {},
    }
    await registerWorkflowDispatchWorker(boss as unknown as PgBoss, { db, now: at(0) })

    await deliver([{ id: 'job-1', data: event }])
    await deliver([{ id: 'job-1', data: event }])
    expect(await activityCount(db)).toBe(1)

    await deliver([{ id: 'job-2', data: event }])
    expect(await activityCount(db)).toBe(2)
  })

  test('the same event queued twice starts the automation once', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('hi')])
    const { queue, deliver } = await fakeQueue(db)
    const first = { ...event, eventKey: 'contact_created:form_submission:s1' }

    await enqueueWorkflowEvent(queue, first)
    await enqueueWorkflowEvent(queue, first)
    await deliver()
    expect(await activityCount(db)).toBe(1)

    // Another submission from the same contact is a new event.
    await enqueueWorkflowEvent(queue, { ...event, eventKey: 'contact_created:form_submission:s2' })
    await deliver()
    expect(await activityCount(db)).toBe(2)
  })

  test('queueing a dead-letter copy again starts only the automations that never got a run', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('one')])
    await addWorkflow([sms('two')])
    const flaky = new Rejects(db, /INSERT INTO workflow_runs/, 1)
    const { queue, deliver } = await fakeQueue(flaky)

    await enqueueWorkflowEvent(queue, { ...event, eventKey: 'contact_created:form_submission:s1' })
    const [failed] = await deliver().catch((e: FailedJob) => [e.job])
    expect(await activityCount(db)).toBe(1)

    // pg-boss copies only the data to the dead-letter queue, so the job ID is new.
    await queue.send('workflow.dispatch', structuredClone(failed?.data ?? {}))
    await deliver()
    expect(await activityCount(db)).toBe(2)
  })

  test('redelivering the same event does not start the automation again', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('hi')])
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await activityCount(db)).toBe(1)

    // A different event is a new occurrence and runs normally.
    await dispatchWorkflowEvent({ db, now: at(0) }, event, { eventKey: 'job-2' })
    expect(await activityCount(db)).toBe(2)
  })

  test('a redelivered event starts only the automations that never got a run', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('one')])
    await addWorkflow([sms('two')])
    const flaky = new Rejects(db, /INSERT INTO workflow_runs/, 1)

    await expect(dispatchWorkflowEvent({ db: flaky, now: at(0) }, event, { eventKey: 'job-1' })).rejects.toThrow()
    expect(await activityCount(db)).toBe(1) // the other automation was not held up

    await dispatchWorkflowEvent({ db: flaky, now: at(0) }, event, { eventKey: 'job-1' })
    expect(await activityCount(db)).toBe(2)
  })

  test('a crash right after an action is saved does not repeat that action', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('hi'), tag('after')])
    const dying = new DiesAfter(db, /INSERT INTO timeline_events/)
    await dispatchWorkflowEvent({ db: dying, now: at(0) }, event, { eventKey: 'job-1' }).catch(() => {})
    expect(await activityCount(db)).toBe(1)

    // Until the dead worker's claim expires nobody else may touch the run.
    await resumeDueRuns({ db, now: at(1000) })
    expect(await tagsOf(db)).toEqual([])

    await resumeDueRuns({ db, now: at(HOUR) })
    expect(await activityCount(db)).toBe(1)
    expect(await tagsOf(db)).toEqual(['after'])
    const [run] = await db.query<{ status: string }>('SELECT status FROM workflow_runs')
    expect(run?.status).toBe('completed')
  })

  test('a worker that lost its claim can neither act on the run nor release it', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('one'), sms('hi')])
    let stolen = false
    // After the first step, another worker takes over. It hasn't run the second
    // step yet, so both workers are on the same step and only the token differs.
    const slow: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        const rows = await db.query<T>(sql, params)
        if (!stolen && /UPDATE contacts/.test(sql)) {
          stolen = true
          const claimed = await claimDueRun(db, {
            now: at(HOUR)(),
            token: 'new-worker',
            claimExpiresAt: at(2 * HOUR)(),
          })
          expect(claimed?.position).toBe(1)
        }
        return rows
      },
    }
    await dispatchWorkflowEvent({ db: slow, now: at(0) }, event)

    expect(stolen).toBe(true)
    expect(await activityCount(db)).toBe(0)
    const [row] = await db.query<{ status: string; claim_token: string; next_position: number }>(
      'SELECT status, claim_token, next_position FROM workflow_runs',
    )
    expect(row).toEqual({ status: 'running', claim_token: 'new-worker', next_position: 1 })
  })

  test('a failing step is retried later without repeating earlier steps', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([sms('hi'), tag('after')])
    const flaky = new Rejects(db, /UPDATE contacts/, 1)
    const [run] = await dispatchWorkflowEvent({ db: flaky, now: at(0) }, event, { eventKey: 'job-1' })
    expect(run!.status).toBe('waiting')

    await resumeDueRuns({ db: flaky, now: at(HOUR) })
    expect(await activityCount(db)).toBe(1)
    expect(await tagsOf(db)).toEqual(['after'])
    expect((await getRun(db, run!.id))?.status).toBe('completed')
  })

  test('a step that always fails ends the run as failed, with the step recorded', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('never')])
    const broken = new Rejects(db, /UPDATE contacts/)
    const [run] = await dispatchWorkflowEvent({ db: broken, now: at(0) }, event)
    // The dispatch was the first attempt.
    for (let i = 1; i < MAX_ATTEMPTS - 1; i++) await resumeDueRuns({ db: broken, now: at(i * HOUR) })
    expect((await getRun(db, run!.id))?.status).toBe('waiting')
    await resumeDueRuns({ db: broken, now: at(MAX_ATTEMPTS * HOUR) })

    const final = await getRun(db, run!.id)
    expect(final?.status).toBe('failed')
    expect(final?.finished_at).toBeTruthy()
    expect(final?.steps).toHaveLength(1)
    expect(final?.steps[0]).toEqual({
      position: 0,
      type: 'add_tag',
      status: 'failed',
      detail: `Failed after ${MAX_ATTEMPTS} attempts`,
    })
  })

  test('a run that keeps crashing its worker is stopped instead of looping forever', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('never')])
    const crash = () => {
      let dead = false
      return {
        async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
          if (/UPDATE contacts/.test(sql)) dead = true
          if (dead) throw new Error('process died')
          return db.query<T>(sql, params)
        },
      } satisfies Database
    }
    await dispatchWorkflowEvent({ db: crash(), now: at(0) }, event).catch(() => {})
    for (let i = 1; i <= MAX_ATTEMPTS + 2; i++) {
      await resumeDueRuns({ db: crash(), now: at(i * HOUR) }).catch(() => {})
    }
    const [run] = await db.query<{ status: string }>('SELECT status FROM workflow_runs')
    expect(run?.status).toBe('failed')
  })

  const NOT_COMPLETED = `All steps ran, but the run couldn't be marked complete after ${MAX_ATTEMPTS} attempts`

  test('a run whose steps all ran but that cannot be marked complete stops after the attempt limit', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('once')])
    const stuck = new Rejects(db, /SET status = 'completed'/)
    const [run] = await dispatchWorkflowEvent({ db: stuck, now: at(0) }, event)
    // The dispatch was the first attempt.
    for (let i = 1; i < MAX_ATTEMPTS - 1; i++) await resumeDueRuns({ db: stuck, now: at(i * HOUR) })
    expect((await getRun(db, run!.id))?.status).toBe('waiting')
    await resumeDueRuns({ db: stuck, now: at(MAX_ATTEMPTS * HOUR) })

    const final = await getRun(db, run!.id)
    expect(final?.status).toBe('failed')
    expect(final?.finished_at).toBeTruthy()
    expect(final?.steps.map((s) => s.status)).toEqual(['done', 'failed'])
    expect(final?.steps[1]).toEqual({ position: 1, type: 'finish', status: 'failed', detail: NOT_COMPLETED })
    expect(await tagsOf(db)).toEqual(['once'])

    // Nothing is left to pick up later.
    await resumeDueRuns({ db: stuck, now: at(100 * HOUR) })
    expect((await getRun(db, run!.id))?.status).toBe('failed')
    expect(await tagsOf(db)).toEqual(['once'])
  })

  test('a run whose worker keeps dying while marking it complete is stopped instead of looping forever', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('once')])
    const crash = () => {
      let dead = false
      return {
        async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
          if (/SET status = 'completed'/.test(sql)) dead = true
          if (dead) throw new Error('process died')
          return db.query<T>(sql, params)
        },
      } satisfies Database
    }
    await dispatchWorkflowEvent({ db: crash(), now: at(0) }, event).catch(() => {})
    for (let i = 1; i <= MAX_ATTEMPTS + 2; i++) {
      await resumeDueRuns({ db: crash(), now: at(i * HOUR) }).catch(() => {})
    }
    const [run] = await db.query<{ status: string; steps: { status: string; detail: string }[] }>(
      'SELECT status, steps FROM workflow_runs',
    )
    expect(run?.status).toBe('failed')
    expect(run?.steps.at(-1)?.detail).toBe(NOT_COMPLETED)
    expect(await tagsOf(db)).toEqual(['once'])
  })

  test('a run that is marked complete on a later attempt is completed, not failed', async () => {
    const { db, addWorkflow } = await setup()
    await addWorkflow([tag('once')])
    const flaky = new Rejects(db, /SET status = 'completed'/, MAX_ATTEMPTS - 1)
    const [run] = await dispatchWorkflowEvent({ db: flaky, now: at(0) }, event)
    for (let i = 1; i < MAX_ATTEMPTS; i++) await resumeDueRuns({ db: flaky, now: at(i * HOUR) })
    const final = await getRun(db, run!.id)
    expect(final?.status).toBe('completed')
    expect(final?.steps.map((s) => s.status)).toEqual(['done'])
  })
})

describe('upgrading an existing database', () => {
  test('adds the new columns and never resumes a run from before the upgrade', async () => {
    const { pg, db, addWorkflow } = await setup()
    const id = await addWorkflow([wait30, tag('after')])
    await pg.exec(`
      DROP TABLE workflow_runs;
      CREATE TABLE workflow_runs (
        id text PRIMARY KEY,
        location_id text NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        workflow_id text NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
        trigger_type text NOT NULL,
        status text NOT NULL DEFAULT 'running',
        steps jsonb NOT NULL DEFAULT '[]',
        started_at timestamptz DEFAULT now(),
        finished_at timestamptz
      );`)
    for (const status of ['waiting', 'running']) {
      await db.query(
        `INSERT INTO workflow_runs (id, location_id, workflow_id, contact_id, trigger_type, status)
         VALUES ($1,$2,$3,$4,'contact_created',$5)`,
        [`old_${status}`, loc, id, contactId, status],
      )
    }

    await pg.exec(SCHEMA)
    await pg.exec(SCHEMA) // running the migration twice is safe

    await resumeDueRuns({ db, now: at(365 * 24 * HOUR) })
    expect(await tagsOf(db)).toEqual([])
    expect((await getRun(db, 'old_waiting'))?.status).toBe('waiting')
    expect((await getRun(db, 'old_running'))?.status).toBe('running')

    // New runs work on the upgraded table.
    const [run] = await dispatchWorkflowEvent({ db, now: at(0) }, event)
    await resumeDueRuns({ db, now: at(HOUR) })
    expect((await getRun(db, run!.id))?.status).toBe('completed')
  })
})

test('run records returned to the app leave out the engine bookkeeping', async () => {
  const { db, addWorkflow } = await setup()
  const id = await addWorkflow([wait30])
  const run = await runWorkflow({ db, now: at(0) }, manual(id))
  const [listed] = await new WorkflowRunsRepo(db, loc).listByWorkflow(id)
  const expected = [
    'contact_id', 'finished_at', 'id', 'location_id', 'started_at',
    'status', 'steps', 'trigger_type', 'workflow_id',
  ]
  expect(Object.keys(run).sort()).toEqual(expected)
  expect(Object.keys(listed!).sort()).toEqual(expected)
})

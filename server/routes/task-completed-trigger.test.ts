import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, describe, expect, test } from 'vitest'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { contactsRoute } from './contacts'
import { workflowsRoute } from './workflows'

// Rules 29 to 32 in workflows/automation-start/CONTEXT.md: a "Task completed" automation starts
// once each time a person marks a task done. The key is the task and the time it was first
// marked done, so marking it done again starts nothing new, and reopening it and marking it
// done again starts it again. Real routes and real SQL (PGlite).

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const OTHER = 'loc_other'

const open: PGlite[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup() {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','tasktest'), ($2,'Other','other')", [LOC, OTHER])
  for (const loc of [LOC, OTHER]) {
    await db.query("INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Maya Price')", [`c-${loc}`, loc])
  }

  // A "Task completed" automation that tags whoever it runs for.
  const automation = async (loc: string, mark: string, status: 'live' | 'draft' = 'live') => {
    const wf = await new WorkflowsRepo(db, loc).create({ name: mark, triggerType: 'task_completed' })
    if (status === 'live') await new WorkflowsRepo(db, loc).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: mark } }])
    return wf
  }
  const done = await automation(LOC, 'task-done')
  await automation(LOC, 'draft-done', 'draft')
  await automation(OTHER, 'other-done')

  const events: WorkflowEvent[] = []
  let failNext = 0
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    if (failNext > 0) {
      failNext--
      throw new Error('queue unavailable')
    }
    await dispatchWorkflowEvent({ db }, e)
  }

  const app = new Hono<AppEnv>()
  app.onError((_err, c) => c.json({ error: 'server error' }, 500))
  app.use('/loc/:loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', c.req.param('loc'))
    await next()
  })
  app.route('/loc/:loc/contacts', contactsRoute({ db, dispatch }))
  app.route('/loc/:loc/workflows', workflowsRoute({ db }))

  const call = (method: string, path: string, body?: unknown, loc = LOC) =>
    app.request(`/loc/${loc}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  const addTask = async (title = 'Call back about the roof', loc = LOC) => {
    const r = await call('POST', `/contacts/c-${loc}/tasks`, { title }, loc)
    expect(r.status).toBe(201)
    return ((await r.json()) as { task: { id: string } }).task.id
  }
  const patch = (id: string, body: unknown, loc = LOC) => call('PATCH', `/contacts/c-${loc}/tasks/${id}`, body, loc)

  return {
    db,
    events,
    done,
    call,
    addTask,
    patch,
    complete: (id: string, loc = LOC) => patch(id, { completed: true }, loc),
    reopen: (id: string, loc = LOC) => patch(id, { completed: false }, loc),
    failNextDispatch: () => {
      failNext = 1
    },
  }
}

const runs = (db: PgliteDatabase) =>
  db.query<{ workflow_id: string; location_id: string; contact_id: string | null; event_key: string | null }>(
    "SELECT workflow_id, location_id, contact_id, event_key FROM workflow_runs WHERE trigger_type = 'task_completed' ORDER BY started_at",
  )

const tagged = async (db: PgliteDatabase, contactId: string) =>
  (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [contactId]))[0]?.tags ?? []

const completedAt = async (db: PgliteDatabase, id: string) =>
  (await db.query<{ completed_at: string | Date | null }>('SELECT completed_at FROM contact_tasks WHERE id=$1', [id]))[0]
    ?.completed_at ?? null

describe('rule 29: a "Task completed" automation needs nothing more to start', () => {
  test('it can be made, and switched to, with no setting', async () => {
    const t = await setup()
    const made = await t.call('POST', '/workflows', { name: 'Follow up', triggerType: 'task_completed' })
    expect(made.status).toBe(201)
    const tagWf = await t.call('POST', '/workflows', { name: 'Tagged', triggerType: 'tag_added', triggerConfig: { tag: 'x' } })
    const id = ((await tagWf.json()) as { workflow: { id: string } }).workflow.id
    expect((await t.call('PATCH', `/workflows/${id}`, { triggerType: 'task_completed' })).status).toBe(200)
  })
})

describe('rule 30: marking a task done starts the automation once', () => {
  test("marking a task done starts the live automation once, for the task's contact, keyed by the task and when it was done", async () => {
    const t = await setup()
    const id = await t.addTask()
    expect((await t.complete(id)).status).toBe(200)
    const at = await completedAt(t.db, id)
    expect(at).not.toBeNull()
    const r = await runs(t.db)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ workflow_id: t.done.id, location_id: LOC, contact_id: `c-${LOC}` })
    expect(r[0]!.event_key).toBe(`task_completed:task_completion:${id}@${new Date(at!).toISOString()}`)
    expect(await tagged(t.db, `c-${LOC}`)).toEqual(['task-done'])
  })

  test('marking it done again keeps the first time it was done and starts nothing new', async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.complete(id)
    const first = await completedAt(t.db, id)
    await new Promise((r) => setTimeout(r, 5))
    expect((await t.complete(id)).status).toBe(200)
    expect((await t.patch(id, { title: 'Call back today', completed: true })).status).toBe(200)
    expect(String(await completedAt(t.db, id))).toBe(String(first))
    expect(await runs(t.db)).toHaveLength(1)
  })

  test('two clicks at once start it once', async () => {
    const t = await setup()
    const id = await t.addTask()
    const res = await Promise.all([t.complete(id), t.complete(id)])
    expect(res.map((r) => r.status)).toEqual([200, 200])
    expect(await runs(t.db)).toHaveLength(1)
  })

  test('reopening it and marking it done again starts it again', async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.complete(id)
    await new Promise((r) => setTimeout(r, 5))
    expect((await t.reopen(id)).status).toBe(200)
    expect(await completedAt(t.db, id)).toBeNull()
    await t.complete(id)
    const r = await runs(t.db)
    expect(r).toHaveLength(2)
    expect(r[0]!.event_key).not.toBe(r[1]!.event_key)
  })

  test('each task is its own event', async () => {
    const t = await setup()
    const a = await t.addTask('Send the contract')
    const b = await t.addTask('Book the inspection')
    await t.complete(a)
    await t.complete(b)
    expect(await runs(t.db)).toHaveLength(2)
  })

  test('a draft automation, or one in another location, starts nothing', async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.complete(id)
    expect((await runs(t.db)).map((x) => x.workflow_id)).toEqual([t.done.id])
    const other = await t.addTask('Elsewhere', OTHER)
    await t.complete(other, OTHER)
    const all = await runs(t.db)
    expect(all).toHaveLength(2)
    expect(all[1]!.location_id).toBe(OTHER)
  })

  test("a task reached through another contact or location is not found and starts nothing", async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.db.query("INSERT INTO contacts (id, location_id, name) VALUES ('c-two',$1,'Sam Lee')", [LOC])
    expect((await t.call('PATCH', `/contacts/c-two/tasks/${id}`, { completed: true })).status).toBe(404)
    expect((await t.complete(id, OTHER)).status).toBe(404)
    expect(t.events).toHaveLength(0)
  })
})

describe('rule 31: nothing else on a task starts it', () => {
  test('making, editing, reopening and deleting a task start nothing', async () => {
    const t = await setup()
    const id = await t.addTask()
    expect((await t.patch(id, { title: 'Call back Friday', dueAt: '2026-12-20' })).status).toBe(200)
    expect((await t.reopen(id)).status).toBe(200)
    expect((await t.call('DELETE', `/contacts/c-${LOC}/tasks/${id}`)).status).toBe(200)
    expect(t.events).toHaveLength(0)
    expect(await runs(t.db)).toHaveLength(0)
  })

  test('editing a task that is already done starts nothing new', async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.complete(id)
    expect((await t.patch(id, { title: 'Called back' })).status).toBe(200)
    expect(t.events).toHaveLength(1)
    expect(await runs(t.db)).toHaveLength(1)
  })
})

describe('rule 32: if the automations cannot be started, marking it done again starts them once', () => {
  test('the task stays done, the screen is told it failed, and marking it done again starts the run once', async () => {
    const t = await setup()
    const id = await t.addTask()
    t.failNextDispatch()
    expect((await t.complete(id)).status).toBe(500)
    const first = await completedAt(t.db, id)
    expect(first).not.toBeNull()
    expect(await runs(t.db)).toHaveLength(0)
    expect((await t.complete(id)).status).toBe(200)
    expect(String(await completedAt(t.db, id))).toBe(String(first))
    expect(await runs(t.db)).toHaveLength(1)
    expect((await t.complete(id)).status).toBe(200)
    expect(await runs(t.db)).toHaveLength(1)
  })
})

describe('the whole app hands the task route the automation starter', () => {
  test('marking a task done in the web app sends the task event', async () => {
    const t = await setup()
    const id = await t.addTask()
    await t.db.query(
      "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
    )
    await t.db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [LOC])
    const sent: WorkflowEvent[] = []
    const app = createApp({
      db: t.db,
      sessionSecret: 'test-session',
      webhookSecret: 'test-webhook',
      secure: false,
      dispatch: async (e: WorkflowEvent) => {
        sent.push(e)
      },
    })
    const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, 'test-session')}`
    const res = await app.request(`/api/loc/${LOC}/contacts/c-${LOC}/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ completed: true }),
    })
    expect(res.status).toBe(200)
    expect(sent.map((e) => [e.triggerType, e.contactId])).toEqual([['task_completed', `c-${LOC}`]])
    expect(sent[0]!.eventKey).toMatch(new RegExp(`^task_completed:task_completion:${id}@`))
  })
})

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import { resumeDueRuns } from '../jobs/workflow-runner'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'

// Putting a person into an automation by hand, seeing who is in it, and taking them out
// (workflows/automation-start and workflows/automation-run). Real SQL; nothing here can reach a network.

const SECRET = 'test-secret-test-secret-test-secret'

beforeEach(() => void vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests'))))
afterEach(() => vi.unstubAllGlobals())

async function setup() {
  const { db } = await openTestShop()
  await db.query("INSERT INTO operators (id, email, name, role, password_hash) VALUES ('bot','bot@example.test','Bot','agent','x')")
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('bot','shop')")
  await db.query(
    `INSERT INTO contacts (id, location_id, name) VALUES ('c1','shop','Riley Stone'), ('c2','shop','Sam Poe'), ('x1','other','Not Ours')`,
  )
  const flows = new WorkflowsRepo(db, 'shop')
  const flow = await flows.create({ name: 'Follow up on a quote', triggerType: 'contact_created' })
  await new WorkflowActionsRepo(db, 'shop').replaceAll(flow.id, [
    { type: 'add_tag', config: { tag: 'in-follow-up' } },
    { type: 'wait', config: { days: 2 } },
    { type: 'add_tag', config: { tag: 'second' } },
  ])
  await flows.update(flow.id, { status: 'live' })
  const notify = vi.fn(async () => {})
  const app = createApp({ db, notify, sessionSecret: SECRET, webhookSecret: 'hook', secure: false } as never)
  const call = async (method: string, path: string, body?: unknown, who = 'al', loc = 'shop') => {
    const res = await app.request(`/api/loc/${loc}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Record<string, any> }
  }
  const add = (contactId: string, who?: string) => call('POST', `/workflows/${flow.id}/people`, { contactId }, who)
  const runs = () => db.query<{ status: string }>('SELECT status FROM workflow_runs')
  return { db, flow, flows, call, add, runs, notify }
}

test('a person added by hand starts at the first step, and shows who added them', async () => {
  const t = await setup()
  const added = await t.add('c1')
  expect(added.status).toBe(201)
  expect(added.body.run).toMatchObject({ contact_id: 'c1', status: 'waiting', trigger_type: 'added_by_hand' })
  const [contact] = await t.db.query<{ tags: string[] }>("SELECT tags FROM contacts WHERE id = 'c1'")
  expect(contact!.tags).toEqual(['in-follow-up'])

  const people = await t.call('GET', `/workflows/${t.flow.id}/people`)
  expect(people.body.people).toEqual([
    expect.objectContaining({ contact_id: 'c1', contact_name: 'Riley Stone', added_by_name: 'Al', status: 'waiting' }),
  ])
  expect(people.body.people[0].resume_at).toBeTruthy()

  const theirs = await t.call('GET', '/contacts/c1/automations')
  expect(theirs.body.automations).toEqual([
    expect.objectContaining({ workflow_id: t.flow.id, workflow_name: 'Follow up on a quote', added_by_name: 'Al' }),
  ])
  expect((await t.call('GET', '/contacts/c2/automations')).body.automations).toEqual([])
})

test('nobody is in it twice: not when added again, and not from two quick taps', async () => {
  const t = await setup()
  const both = await Promise.all([t.add('c1'), t.add('c1')])
  expect(await t.runs()).toHaveLength(1)
  expect(both.some((r) => r.status === 201)).toBe(true)
  const again = await t.add('c1')
  expect(again.status).toBe(409)
  expect(again.body.error).toBe('Riley Stone is already in this automation.')
  expect(await t.runs()).toHaveLength(1)
})

test('someone still waiting from an earlier start counts, even when a later start has finished', async () => {
  const t = await setup()
  await t.add('c1')
  await t.db.query(
    `INSERT INTO workflow_runs (id, location_id, workflow_id, contact_id, trigger_type, status, started_at)
     VALUES ('later', 'shop', $1, 'c1', 'contact_created', 'completed', now() + interval '1 hour')`, [t.flow.id])
  expect((await t.add('c1')).status).toBe(409)
})

test('once they are out, they can be added again', async () => {
  const t = await setup()
  const first = await t.add('c1')
  await t.call('POST', `/workflows/${t.flow.id}/runs/${first.body.run.id}/stop`)
  expect((await t.add('c1')).status).toBe(201)
  expect((await t.runs()).map((r) => r.status).sort()).toEqual(['stopped', 'waiting'])
})

test('it must be on, and the person must be a contact here who is not archived', async () => {
  const t = await setup()
  expect((await t.add('x1')).status).toBe(404)
  expect((await t.add('nobody')).status).toBe(404)
  await t.db.query("UPDATE contacts SET archived_at = now() WHERE id = 'c2'")
  expect(await t.add('c2')).toMatchObject({ status: 409, body: { error: 'Sam Poe is archived. Restore them first.' } })
  await t.flows.update(t.flow.id, { status: 'draft' })
  expect(await t.add('c1')).toMatchObject({ status: 409, body: { error: 'Turn this automation on first, then add people to it.' } })
  expect(await t.runs()).toEqual([])
})

test('the AI login cannot put a person into an automation', async () => {
  const t = await setup()
  expect((await t.add('c1', 'bot')).status).toBe(403)
  expect(await t.runs()).toEqual([])
})

test('taking someone out ends it for good, says who did it, and only works once', async () => {
  const t = await setup()
  const { run } = (await t.add('c1')).body
  const out = await t.call('POST', `/workflows/${t.flow.id}/runs/${run.id}/stop`, undefined, 'zoe')
  expect(out).toMatchObject({ status: 200, body: { run: { status: 'stopped' } } })
  expect(out.body.run.steps.at(-1)).toMatchObject({ status: 'skipped', detail: 'Stopped by Zoe' })
  expect((await t.call('POST', `/workflows/${t.flow.id}/runs/${run.id}/stop`)).status).toBe(409)

  await resumeDueRuns({ db: t.db, now: () => new Date(Date.now() + 9 * 86_400_000) })
  const [contact] = await t.db.query<{ tags: string[] }>("SELECT tags FROM contacts WHERE id = 'c1'")
  expect(contact!.tags).toEqual(['in-follow-up'])
  expect((await t.call('GET', `/workflows/${t.flow.id}/people`)).body.people).toEqual([])
})

test('someone in an automation that was turned off shows as on hold', async () => {
  const t = await setup()
  await t.add('c1')
  const paused = async () => (await t.call('GET', `/workflows/${t.flow.id}/people`)).body.people[0].paused
  expect(await paused()).toBe(false)
  await t.flows.update(t.flow.id, { status: 'draft' })
  expect(await paused()).toBe(true)
})

test("another business cannot see or stop this one's people", async () => {
  const t = await setup()
  const { run } = (await t.add('c1')).body
  expect((await t.call('GET', `/workflows/${t.flow.id}/people`, undefined, 'out', 'other')).status).toBe(404)
  expect((await t.call('POST', `/workflows/${t.flow.id}/runs/${run.id}/stop`, undefined, 'out', 'other')).status).toBe(404)
  expect((await t.runs())[0]!.status).toBe('waiting')
})

test('the stop-on-reply switch is on or off, nothing else, and off is not saved', async () => {
  const t = await setup()
  const save = (stopOnReply: unknown) => t.call('PATCH', `/workflows/${t.flow.id}`, { triggerConfig: { stopOnReply } })
  expect((await save('yes')).status).toBe(400)
  expect((await save(true)).body.workflow.trigger_config).toEqual({ stopOnReply: true })
  expect((await save(false)).body.workflow.trigger_config).toEqual({})
})

test.each(['people', 'run'])('an "Alert the team" step really alerts when started from here (%s)', async (path) => {
  const t = await setup()
  await new WorkflowActionsRepo(t.db, 'shop').replaceAll(t.flow.id, [
    { type: 'notify_team', config: { to: 'everyone', message: 'Call them' } },
  ])
  expect((await t.call('POST', `/workflows/${t.flow.id}/${path}`, { contactId: 'c1' })).status).toBe(201)
  expect(t.notify).toHaveBeenCalledTimes(1)
})

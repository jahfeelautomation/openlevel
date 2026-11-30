import { FakeDatabase } from '../db/fake-database'
import { WorkflowRunsRepo, type WorkflowRunStep, claimDueRun } from './workflow-runs-repo'

const CLAIM = { runId: 'run1', token: 'tok', position: 2 }
const LATER = new Date('2026-01-01T00:05:00Z')

test('constructor enforces the tenancy guard', () => {
  expect(() => new WorkflowRunsRepo(new FakeDatabase(), '')).toThrow(/locationId is required/)
})

test('create sets location_id as $1 and carries workflow/contact/trigger', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'run1', location_id: 'locA', workflow_id: 'wf1', status: 'running' }])
  const repo = new WorkflowRunsRepo(db, 'locA')
  const run = await repo.create({
    workflowId: 'wf1',
    contactId: 'c1',
    triggerType: 'contact_created',
    actions: [],
    requiresLive: true,
    eventKey: 'job1',
    token: 'tok',
    claimExpiresAt: LATER,
  })

  expect(run?.id).toBe('run1')
  const p = db.calls[0]?.params
  expect(p?.[0]).toBe('locA') // $1 = location_id
  expect(p?.[2]).toBe('wf1')
  expect(p?.[3]).toBe('c1')
  expect(p?.[4]).toBe('contact_created')
})

test('advance adds one step to the log and only for the worker holding the claim', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'run1', status: 'running' }])
  const repo = new WorkflowRunsRepo(db, 'locA')
  const step: WorkflowRunStep = { position: 2, type: 'add_tag', status: 'skipped', detail: 'No tag configured' }
  await repo.advance(CLAIM, step, null, LATER)

  expect(db.calls).toHaveLength(1)
  const call = db.calls[0]
  expect(call?.sql).toMatch(/steps\s*=\s*steps\s*\|\|/i) // appends, never overwrites
  expect(call?.params).toEqual(['locA', 'run1', 'tok', 2, JSON.stringify([step]), LATER.toISOString()])
})

test('every way of letting go of a run is scoped to the location and the claim', async () => {
  const db = new FakeDatabase()
  const repo = new WorkflowRunsRepo(db, 'locA')
  const step: WorkflowRunStep = { position: 2, type: 'wait', status: 'waiting', detail: 'Waiting' }
  await repo.startWait(CLAIM, step, LATER)
  await repo.hold(CLAIM, LATER)
  await repo.retryAt(CLAIM, LATER)
  await repo.complete(CLAIM)
  await repo.fail(CLAIM, { ...step, status: 'failed' })

  expect(db.calls).toHaveLength(5)
  for (const call of db.calls) {
    expect(call.params?.slice(0, 4)).toEqual(['locA', 'run1', 'tok', 2])
    expect(call.sql).toMatch(/location_id = \$1 AND id = \$2 AND claim_token = \$3\s+AND next_position = \$4/)
    expect(call.sql).toContain('claim_token = NULL')
  }
})

test("claimDueRun keeps the engine's own columns out of the run", async () => {
  const db = new FakeDatabase()
  const actions = [{ type: 'add_tag', config: { tag: 'vip' } }]
  db.enqueue([
    { id: 'run1', location_id: 'locA', action_snapshot: actions, next_position: 2, attempts: 1 },
  ])
  const claimed = await claimDueRun(db, { now: new Date(), token: 'tok', claimExpiresAt: LATER })

  expect(claimed).toEqual({
    run: { id: 'run1', location_id: 'locA' },
    actions,
    position: 2,
    attempts: 1,
  })
})

test('listByWorkflow scopes to location, filters by workflow, newest-first with a limit', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'run1' }])
  const repo = new WorkflowRunsRepo(db, 'locA')
  await repo.listByWorkflow('wf1')

  expect(db.calls[0]?.sql).toMatch(/order by started_at desc/i)
  expect(db.calls[0]?.params).toEqual(['locA', 'wf1', 20])
})

test('get scopes the lookup to the location', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'run1', location_id: 'locA' }])
  const repo = new WorkflowRunsRepo(db, 'locA')
  const run = await repo.get('run1')

  expect(run?.id).toBe('run1')
  expect(db.calls[0]?.params).toEqual(['locA', 'run1'])
})

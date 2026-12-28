import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, test } from 'vitest'
import type { Database } from '../db/database'
import type { Alert } from '../notifications/deliver'
import { PgliteDatabase } from '../db/pglite-database'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { type WorkflowActionInput, WorkflowsRepo } from '../repos/workflows-repo'
import { dispatchWorkflowEvent } from './workflow-dispatcher'

// The "Alert the team" automation step: it sends a bell and phone alert to everyone on this
// location's team, to one person, or to whoever owns the contact. Real runner, repos and database.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const T0 = new Date('2030-01-01T00:00:00Z').getTime()
const loc = 'loc_test'
const contactId = 'c_test'

const at = (ms: number) => () => new Date(T0 + ms)
const alertTeam = (to: unknown, message: unknown = 'New lead: {{name}}'): WorkflowActionInput => ({
  type: 'notify_team' as WorkflowActionInput['type'],
  config: { to, message },
})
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
const stepsOf = async (db: Database) => {
  const [run] = await db.query<{ steps: { type: string; status: string; detail: string }[] }>(
    'SELECT steps FROM workflow_runs ORDER BY started_at LIMIT 1',
  )
  return run?.steps ?? []
}

const run = async (steps: WorkflowActionInput[], before?: (db: Database) => Promise<unknown>) => {
  const { db, addWorkflow } = await setup()
  if (before) await before(db)
  await addWorkflow(steps)
  const alerts: Alert[] = []
  const go = () =>
    dispatchWorkflowEvent({ db, now: at(0), notify: async (a) => void alerts.push(a) }, event, { eventKey: 'job-1' })
  await go()
  return { db, alerts, go, steps: await stepsOf(db) }
}
const giveTo = (operatorId: string) => (db: Database) =>
  db.query('UPDATE contacts SET owner_id = $1 WHERE id = $2', [operatorId, contactId])

describe('Alert the team step', () => {
  test('sends everyone the message with the customer filled in, and opens the customer', async () => {
    const { alerts, steps } = await run([alertTeam('everyone')])
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      locationId: loc,
      kind: 'team_alert',
      body: 'New lead: Derek Lane',
      target: { screen: 'contact', id: contactId },
    })
    expect(alerts[0]?.onlyTo).toBeUndefined()
    expect(steps[0]).toMatchObject({ type: 'notify_team', status: 'done' })
  })

  test('for everyone, says whose customer it is so "only mine" still works', async () => {
    const { alerts } = await run([alertTeam('everyone')], giveTo('op_al'))
    expect(alerts[0]?.assigneeId).toBe('op_al')
  })

  test('sends one picked person only', async () => {
    const { alerts, steps } = await run([alertTeam('op_al')])
    expect(alerts.map((a) => a.onlyTo)).toEqual([['op_al']])
    expect(steps[0]?.detail).toContain('Al Diaz')
  })

  test('sends the owner, even one an earlier step just picked', async () => {
    const { alerts } = await run([assignTo('op_zoe'), alertTeam('owner')])
    expect(alerts.filter((a) => a.kind === 'team_alert').map((a) => a.onlyTo)).toEqual([['op_zoe']])
  })

  test('does not send again when the same event comes in twice', async () => {
    const { alerts, go } = await run([alertTeam('everyone')])
    await go()
    expect(new Set(alerts.map((a) => a.eventKey)).size).toBe(alerts.length)
    expect(alerts).toHaveLength(1)
  })

  test('gives two alert steps in one automation their own keys', async () => {
    const { alerts } = await run([alertTeam('everyone', 'One'), alertTeam('everyone', 'Two')])
    expect(alerts.map((a) => a.body)).toEqual(['One', 'Two'])
    expect(alerts[0]?.eventKey).not.toBe(alerts[1]?.eventKey)
  })

  test.each([
    ['nobody owns the contact', 'owner', 'Hi', 'no owner'],
    ['the person is not on this team', 'op_out', 'Hi', 'not on'],
    ['nobody was picked', '', 'Hi', 'picked'],
    ['the message is empty', 'everyone', '  ', 'message'],
  ])('skips and carries on when %s', async (_why, to, message, says) => {
    const { alerts, steps } = await run([alertTeam(to, message), alertTeam('op_zoe', 'Still here')])
    expect(steps[0]).toMatchObject({ status: 'skipped' })
    expect(steps[0]?.detail).toContain(says)
    expect(alerts.map((a) => a.body)).toEqual(['Still here'])
  })

  test('skips when the message comes out empty for this contact', async () => {
    const oneName = (db: Database) => db.query("UPDATE contacts SET name = 'Derek' WHERE id = $1", [contactId])
    const { alerts, steps } = await run([alertTeam('everyone', '{{last_name}}')], oneName)
    expect(steps[0]).toMatchObject({ status: 'skipped' })
    expect(steps[0]?.detail).toContain('empty')
    expect(alerts).toEqual([])
  })
})

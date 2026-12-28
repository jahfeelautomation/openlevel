import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import type { TriggerType } from '../lib/automation-vocab'
import { CalendarsRepo } from '../repos/calendars-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { calendarsRoute } from './calendars'

// Rules 33 to 35 in workflows/automation-start/CONTEXT.md: marking a visit completed or
// no-show starts the automations for that result, once for each visit and result.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test')", [LOC])
  const live = async (triggerType: TriggerType, tag: string) => {
    const wf = await new WorkflowsRepo(db, LOC).create({ name: tag, triggerType })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag } }])
  }
  await live('appointment_completed', 'visited')
  await live('appointment_no_show', 'missed')

  let failNext = false
  const app = new Hono<AppEnv>()
  app.use('/loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', LOC)
    await next()
  })
  app.route(
    '/loc/calendars',
    calendarsRoute({
      db,
      dispatch: async (e) => {
        if (failNext) {
          failNext = false
          throw new Error('queue down')
        }
        await dispatchWorkflowEvent({ db }, e)
      },
    }),
  )

  const calendar = await new CalendarsRepo(db, LOC).create({ name: 'Visits', durationMin: 30 })
  const who = await new ContactsRepo(db, LOC).upsertByMatch({ name: 'Olivia Reed', phone: '+15125550148' }, 'manual')
  const send = (method: string, path: string, body: unknown) =>
    app.request(`/loc/calendars${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const booked = await send('POST', '/appointments', {
    calendarId: calendar.id,
    contactId: who.id,
    title: 'Estimate',
    startsAt: '2030-03-04T10:00:00.000Z',
    endsAt: '2030-03-04T10:30:00.000Z',
  })
  expect(booked.status).toBe(201)
  const { appointment } = (await booked.json()) as { appointment: { id: string } }
  const change = (body: unknown) => send('PATCH', `/appointments/${appointment.id}`, body)
  const runs = () =>
    db.query<{ trigger_type: string; contact_id: string; event_key: string }>(
      'SELECT trigger_type, contact_id, event_key FROM workflow_runs ORDER BY started_at',
    )
  const failNextStart = () => {
    failNext = true
  }
  return { id: appointment.id, contactId: who.id, change, runs, failNextStart }
}

describe('a visit result starts its automations', () => {
  test.each([
    ['completed', 'appointment_completed'],
    ['no_show', 'appointment_no_show'],
  ])('marking a visit %s starts only the automations for that result', async (status, trigger) => {
    const { id, contactId, change, runs } = await setup()
    expect((await change({ status })).status).toBe(200)
    expect(await runs()).toEqual([
      { trigger_type: trigger, contact_id: contactId, event_key: `${trigger}:appointment:${id}` },
    ])
  })

  test('marking it again, or undoing and marking it again, starts nothing new', async () => {
    const { change, runs } = await setup()
    for (const status of ['completed', 'completed', 'scheduled', 'completed']) await change({ status })
    expect(await runs()).toHaveLength(1)
  })

  test('confirming, cancelling or moving a visit starts neither', async () => {
    const { change, runs } = await setup()
    await change({ status: 'confirmed' })
    await change({ startsAt: '2030-03-04T12:00:00.000Z', endsAt: '2030-03-04T12:30:00.000Z' })
    await change({ status: 'cancelled' })
    expect(await runs()).toEqual([])
  })

  test('moving a visit that is already completed starts nothing', async () => {
    const { change, runs } = await setup()
    await change({ status: 'completed' })
    await change({ startsAt: '2030-03-04T12:00:00.000Z', endsAt: '2030-03-04T12:30:00.000Z' })
    expect(await runs()).toHaveLength(1)
  })

  test('a change that is refused starts nothing', async () => {
    const { change, runs } = await setup()
    expect((await change({ status: 'completed', was: 'confirmed' })).status).toBe(409)
    expect(await runs()).toEqual([])
  })

  test('if the automations cannot be started, marking the visit again starts them once', async () => {
    const { change, runs, failNextStart } = await setup()
    failNextStart()
    expect((await change({ status: 'completed' })).status).toBe(500)
    expect(await runs()).toHaveLength(0)
    expect((await change({ status: 'completed' })).status).toBe(200)
    expect((await change({ status: 'completed' })).status).toBe(200)
    expect(await runs()).toHaveLength(1)
  })
})

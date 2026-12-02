import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import type { TriggerType } from '../lib/automation-vocab'
import { CalendarsRepo } from '../repos/calendars-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { assistantRoute } from './assistant'
import { calendarsRoute } from './calendars'
import { contactsRoute } from './contacts'
import { federationRoute } from './federation'

// Rules 9 to 11 in workflows/automation-start/CONTEXT.md: a contact added by hand, a booking
// made by staff, and a booking the assistant proposed and staff confirmed each start the
// automations for their trigger once, keyed by the record they saved.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const TOKEN = 'test-federation-token'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test')", [LOC])

  // One live automation for each trigger, each tagging whoever it runs for.
  const live = async (triggerType: TriggerType, tag: string) => {
    const wf = await new WorkflowsRepo(db, LOC).create({ name: tag, triggerType })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag } }])
  }
  await live('contact_created', 'welcomed')
  await live('appointment_booked', 'booked')

  const calendar = await new CalendarsRepo(db, LOC).create({ name: 'Showings', durationMin: 30 })
  const events: WorkflowEvent[] = []
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    await dispatchWorkflowEvent({ db }, e)
  }

  const app = new Hono<AppEnv>()
  app.use('/loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', LOC)
    await next()
  })
  app.route('/loc/contacts', contactsRoute({ db, dispatch }))
  app.route('/loc/calendars', calendarsRoute({ db, dispatch }))
  app.route('/loc/assistant', assistantRoute({ db, dispatch }))
  app.route('/', federationRoute({ db, federationServiceToken: TOKEN, dispatch }))
  return { db, app, calendarId: calendar.id, events }
}

const post = (app: Hono<AppEnv>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

const runs = (db: PgliteDatabase) =>
  db.query<{ trigger_type: string; contact_id: string | null; event_key: string | null; status: string }>(
    'SELECT trigger_type, contact_id, event_key, status FROM workflow_runs ORDER BY started_at',
  )

const contact = (db: PgliteDatabase, name: string, phone: string) =>
  new ContactsRepo(db, LOC).upsertByMatch({ name, phone }, 'manual')

describe('rule 9: a contact added by hand starts new-contact automations', () => {
  test('a new contact starts the automation once, keyed by the contact', async () => {
    const { db, app } = await setup()
    const res = await post(app, '/loc/contacts', { name: 'Olivia Reed', phone: '+15125550148' })
    expect(res.status).toBe(201)
    const { contact: saved } = (await res.json()) as { contact: { id: string } }

    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      trigger_type: 'contact_created',
      contact_id: saved.id,
      event_key: `contact_created:contact:${saved.id}`,
    })
    const tags = await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [saved.id])
    expect(tags[0]?.tags).toContain('welcomed')
  })

  test('adding someone who is already a contact starts nothing', async () => {
    const { db, app } = await setup()
    const first = await post(app, '/loc/contacts', { name: 'Olivia Reed', phone: '+15125550148' })
    const again = await post(app, '/loc/contacts', { name: 'Olivia', phone: '(512) 555-0148' })
    const a = ((await first.json()) as { contact: { id: string } }).contact.id
    const b = ((await again.json()) as { contact: { id: string } }).contact.id
    expect(b).toBe(a)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a contact who came in another way is not new when added by hand', async () => {
    const { db, app } = await setup()
    await contact(db, 'Marcus Lee', '+15125550199')
    const res = await post(app, '/loc/contacts', { name: 'Marcus Lee', phone: '+15125550199' })
    expect(res.status).toBe(201)
    expect(await runs(db)).toHaveLength(0)
  })

  test('two contacts with only a name are two new contacts', async () => {
    const { db, app } = await setup()
    await post(app, '/loc/contacts', { name: 'Walk-in' })
    await post(app, '/loc/contacts', { name: 'Walk-in' })
    const all = await runs(db)
    expect(all).toHaveLength(2)
    expect(new Set(all.map((r) => r.event_key)).size).toBe(2)
  })
})

describe('rule 10: a booking made by staff starts booking automations', () => {
  const at = (h: number) => `2030-03-04T${String(h).padStart(2, '0')}:00:00.000Z`

  test('a booking from the calendar screen starts the automation once, keyed by the appointment', async () => {
    const { db, app, calendarId } = await setup()
    const who = await contact(db, 'Olivia Reed', '+15125550148')
    const res = await post(app, '/loc/calendars/appointments', {
      calendarId,
      title: 'Showing',
      startsAt: at(15),
      endsAt: at(16),
      contactId: who.id,
    })
    expect(res.status).toBe(201)
    const { appointment } = (await res.json()) as { appointment: { id: string } }

    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      trigger_type: 'appointment_booked',
      contact_id: who.id,
      event_key: `appointment_booked:appointment:${appointment.id}`,
    })
  })

  test('a refused booking starts nothing', async () => {
    const { db, app, calendarId } = await setup()
    const book = (startsAt: string, endsAt: string) =>
      post(app, '/loc/calendars/appointments', { calendarId, title: 'Showing', startsAt, endsAt })
    expect((await book(at(15), at(16))).status).toBe(201)
    expect((await book('2030-03-04T15:30:00.000Z', at(17))).status).toBe(409)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a booking with no contact still starts the automation, with no one to tag', async () => {
    const { db, app, calendarId } = await setup()
    const res = await post(app, '/loc/calendars/appointments', {
      calendarId,
      title: 'Hold',
      startsAt: at(9),
      endsAt: at(10),
    })
    expect(res.status).toBe(201)
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]?.contact_id).toBeNull()
  })

  test("a booking for another location's contact is refused and starts nothing", async () => {
    const { db, app, calendarId } = await setup()
    await db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','Other','other')")
    const theirs = await new ContactsRepo(db, 'loc_other').upsertByMatch({ name: 'Not Here', phone: '+15125550111' }, 'manual')
    const res = await post(app, '/loc/calendars/appointments', {
      calendarId,
      title: 'Showing',
      startsAt: at(11),
      endsAt: at(12),
      contactId: theirs.id,
    })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe("That contact isn't in this location. Nothing was booked.")
    expect(await db.query('SELECT id FROM appointments')).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })

  test('moving or cancelling a booking starts nothing new', async () => {
    const { db, app, calendarId } = await setup()
    const res = await post(app, '/loc/calendars/appointments', {
      calendarId,
      title: 'Showing',
      startsAt: at(15),
      endsAt: at(16),
    })
    const { appointment } = (await res.json()) as { appointment: { id: string } }
    const patch = (body: unknown) =>
      app.request(`/loc/calendars/appointments/${appointment.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    expect((await patch({ startsAt: at(18), endsAt: at(19) })).status).toBe(200)
    expect((await patch({ status: 'cancelled' })).status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })
})

describe('rule 11: a booking the assistant proposed starts booking automations once staff confirm it', () => {
  const start = '2030-03-05T15:00:00.000Z'

  test('confirming in the web app starts the automation once, keyed by the appointment', async () => {
    const { db, app } = await setup()
    const who = await contact(db, 'Olivia Reed', '+15125550148')
    const res = await post(app, '/loc/assistant/confirm', {
      verb: 'book_appointment',
      params: { contactId: who.id, start },
    })
    expect(res.status).toBe(200)
    const appts = await db.query<{ id: string }>('SELECT id FROM appointments')
    expect(appts).toHaveLength(1)

    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      trigger_type: 'appointment_booked',
      contact_id: who.id,
      event_key: `appointment_booked:appointment:${appts[0]?.id}`,
    })
  })

  test('confirming the same booking twice books once and starts the automation once', async () => {
    const { db, app } = await setup()
    const who = await contact(db, 'Olivia Reed', '+15125550148')
    const confirm = () =>
      post(app, '/loc/assistant/confirm', { verb: 'book_appointment', params: { contactId: who.id, start } })
    expect((await confirm()).status).toBe(200)
    expect((await confirm()).status).toBe(400)
    expect(await db.query('SELECT id FROM appointments')).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('confirming through the hub starts the automation once', async () => {
    const { db, app } = await setup()
    const who = await contact(db, 'Olivia Reed', '+15125550148')
    const res = await post(
      app,
      '/federation/confirm',
      { verb: 'book_appointment', params: { contactId: who.id, start } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true)
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]?.trigger_type).toBe('appointment_booked')
  })

  test('other confirmed changes start no booking automation', async () => {
    const { db, app } = await setup()
    const who = await contact(db, 'Olivia Reed', '+15125550148')
    const res = await post(app, '/loc/assistant/confirm', {
      verb: 'tag_contact',
      params: { contactId: who.id, tag: 'vip' },
    })
    expect(res.status).toBe(200)
    expect(await runs(db)).toHaveLength(0)
  })
})

describe('the whole app hands each of these routes the automation starter', () => {
  test('adding a contact, booking, and confirming in the web app or the hub each start their automations', async () => {
    const { db, calendarId, events } = await setup()
    await db.query(
      "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
    )
    await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [LOC])
    const dispatch = async (e: WorkflowEvent) => {
      events.push(e)
    }
    const app = createApp({
      db,
      sessionSecret: 'test-session',
      webhookSecret: 'test-webhook',
      secure: false,
      dispatch,
      federationServiceToken: TOKEN,
    })
    const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, 'test-session')}`
    const call = (path: string, body: unknown, headers: Record<string, string> = { cookie }) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })

    const added = await call(`/api/loc/${LOC}/contacts`, { name: 'Olivia Reed', phone: '+15125550148' })
    expect(added.status).toBe(201)
    const who = ((await added.json()) as { contact: { id: string } }).contact.id
    const booked = await call(`/api/loc/${LOC}/calendars/appointments`, {
      calendarId,
      title: 'Showing',
      startsAt: '2030-03-04T09:00:00.000Z',
      endsAt: '2030-03-04T09:30:00.000Z',
    })
    expect(booked.status).toBe(201)
    const web = await call(`/api/loc/${LOC}/assistant/confirm`, {
      verb: 'book_appointment',
      params: { contactId: who, start: '2030-03-05T15:00:00.000Z' },
    })
    expect(web.status).toBe(200)
    const hub = await call(
      '/federation/confirm',
      { verb: 'book_appointment', params: { contactId: who, start: '2030-03-06T15:00:00.000Z' } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(hub.status).toBe(200)

    expect(events.map((e) => e.triggerType)).toEqual([
      'contact_created',
      'appointment_booked',
      'appointment_booked',
      'appointment_booked',
    ])
  })
})

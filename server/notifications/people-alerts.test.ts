import { afterEach, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { ReviewRequestsRepo } from '../repos/review-requests-repo'
import type { Alert } from './deliver'
import { openTestShop } from './test-shop'

// Alerts for what a person does in the app (workflows/app-notifications/CONTEXT.md). Real SQL and routes.

const SECRET = 'test-session'

afterEach(() => { vi.restoreAllMocks() })

async function shop(notify?: (a: Alert) => Promise<void>) {
  const { db } = await openTestShop()
  await db.query("INSERT INTO contacts (id, location_id, name, phones, owner_id) VALUES ('c1','shop','Dana Reed','{+15555550101}',NULL)")
  await db.query("INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id) VALUES ('v1','shop','c1','sms','twilio','x1')")
  await db.query("INSERT INTO pipelines (id, location_id, name) VALUES ('p1','shop','Jobs')")
  await db.query("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('s1','shop','p1','New',0)")
  await db.query(
    `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, value_cents, status)
       VALUES ('d1','shop','p1','s1','c1','Roof job',500000,'open')`,
  )
  await db.query("INSERT INTO calendars (id, location_id, name) VALUES ('k1','shop','Visits')")
  await db.query(
    `INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at)
       VALUES ('a1','shop','k1','c1','Roof check','2027-01-05T15:00:00Z','2027-01-05T16:00:00Z')`,
  )
  const alerts: Alert[] = []
  const events: WorkflowEvent[] = []
  const app = createApp({
    db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false,
    notify: notify ?? (async (a) => { alerts.push(a) }),
    dispatch: async (e) => { events.push(e) },
  })
  const call = async (method: string, path: string, body?: unknown, who = 'zoe') => {
    const res = await app.request(path.startsWith('/') ? path : `/api/loc/shop/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` },
      body: JSON.stringify(body ?? {}),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  return { db, alerts, events, call }
}

const toAl = { locationId: 'shop', actorId: 'zoe', onlyTo: ['al'] }

test('giving someone a conversation tells that person who it is with', async () => {
  const { alerts, call } = await shop()
  expect((await call('PUT', 'conversations/v1/assignee', { operatorId: 'al' })).status).toBe(200)
  expect(alerts).toMatchObject([{
    ...toAl, kind: 'assigned', title: 'Zoe assigned you a conversation', body: 'Dana Reed · (555) 555-0101',
    target: { screen: 'conversation', id: 'v1' },
  }])
})

test('saving the same person again, or clearing it, tells nobody; giving it back later does', async () => {
  const { alerts, call } = await shop()
  await call('PUT', 'conversations/v1/assignee', { operatorId: 'al' })
  await call('PUT', 'conversations/v1/assignee', { operatorId: 'al' })
  await call('PUT', 'conversations/v1/assignee', { operatorId: null })
  expect(alerts).toHaveLength(1)
  await call('PUT', 'conversations/v1/assignee', { operatorId: 'al' })
  expect(alerts).toHaveLength(2)
  expect(alerts[0]!.eventKey).not.toBe(alerts[1]!.eventKey)
})

test('a new contact owner is told', async () => {
  const { alerts, call } = await shop()
  expect((await call('PUT', 'contacts/c1/owner', { ownerId: 'al' })).status).toBe(200)
  expect(alerts).toMatchObject([{ ...toAl, kind: 'assigned', title: 'Zoe assigned you a contact', target: { screen: 'contact', id: 'c1' } }])
})

test('a refused change tells nobody', async () => {
  const { alerts, call } = await shop()
  expect((await call('PUT', 'contacts/c1/owner', { ownerId: 'out' })).status).toBe(400)
  expect((await call('PUT', 'conversations/nope/assignee', { operatorId: 'al' })).status).toBe(404)
  expect(alerts).toEqual([])
})

test('a new task tells the person it is for, with when it is due', async () => {
  const { alerts, call } = await shop()
  const made = await call('POST', 'contacts/c1/tasks', { title: 'Call Dana back', assigneeId: 'al', dueAt: '2027-01-04T14:00:00Z' })
  expect(made.status).toBe(201)
  expect(alerts).toMatchObject([{
    ...toAl, kind: 'task_assigned', title: 'Zoe gave you a task', target: { screen: 'task', id: made.json.task.id, contactId: 'c1' },
  }])
  expect(alerts[0]!.body).toMatch(/^Call Dana back · Dana Reed · Due Mon, Jan 4.*9:00 AM$/)
})

test('handing a task over tells the new person; other task edits do not', async () => {
  const { alerts, call } = await shop()
  const { json } = await call('POST', 'contacts/c1/tasks', { title: 'Order shingles' })
  expect(alerts).toEqual([])
  await call('PATCH', `contacts/c1/tasks/${json.task.id}`, { assigneeId: 'al' })
  await call('PATCH', `contacts/c1/tasks/${json.task.id}`, { title: 'Order more shingles' })
  await call('PATCH', `contacts/c1/tasks/${json.task.id}`, { assigneeId: 'al', priority: 'high' })
  expect(alerts).toMatchObject([{ ...toAl, kind: 'task_assigned', body: 'Order shingles · Dana Reed' }])
})

test('a deal tells its new owner, when made and when handed over', async () => {
  const { alerts, call } = await shop()
  await call('PATCH', 'opportunities/d1', { assignee: 'al' })
  await call('PATCH', 'opportunities/d1', { name: 'Big roof job' })
  await call('POST', 'opportunities', { pipelineId: 'p1', stageId: 's1', contactId: 'c1', name: 'Gutters', assignee: 'al' })
  expect(alerts).toMatchObject([
    { ...toAl, kind: 'assigned', title: 'Zoe assigned you a deal', body: 'Roof job · Dana Reed · $5,000.00', target: { screen: 'deal', id: 'd1' } },
    { ...toAl, kind: 'assigned', body: 'Gutters · Dana Reed' },
  ])
})

test('moving an appointment says the new time, in the calendar’s own time zone', async () => {
  const { db, alerts, call } = await shop()
  await db.query("UPDATE contacts SET owner_id = 'al' WHERE id = 'c1'")
  const res = await call('PATCH', 'calendars/appointments/a1', { startsAt: '2027-01-06T19:00:00Z', endsAt: '2027-01-06T20:00:00Z' })
  expect(res.status).toBe(200)
  expect(alerts).toMatchObject([{
    locationId: 'shop', actorId: 'zoe', assigneeId: 'al', kind: 'booking_changed', title: 'Moved: Dana Reed',
    target: { screen: 'appointment', id: 'a1' },
  }])
  expect(alerts[0]!.body).toMatch(/^Roof check · Now Wed, Jan 6.*2:00 PM$/)
  expect(alerts[0]!.time).toEqual({ at: '2027-01-06T19:00:00.000Z', timezone: 'America/New_York' })
  expect(alerts[0]!.onlyTo).toBeUndefined()
})

test('a visit tells the person it is given to, once', async () => {
  const { alerts, call } = await shop()
  await call('PUT', 'calendars/appointments/a1/assignee', { assigneeId: 'al' })
  await call('PUT', 'calendars/appointments/a1/assignee', { assigneeId: 'al' })
  await call('PUT', 'calendars/appointments/a1/assignee', { assigneeId: null })
  expect(alerts).toHaveLength(1)
  expect(alerts[0]).toMatchObject({
    ...toAl, kind: 'assigned', title: 'Zoe gave you an appointment', target: { screen: 'appointment', id: 'a1' },
  })
  expect(alerts[0]?.body).toMatch(/^Roof check · Dana Reed · .*Jan 5.*10:00 AM$/)
})

test('booking a visit for someone tells them', async () => {
  const { alerts, call } = await shop()
  const visit = { calendarId: 'k1', title: 'Gutters', contactId: 'c1', startsAt: '2027-01-07T15:00:00.000Z', endsAt: '2027-01-07T16:00:00.000Z' }
  expect((await call('POST', 'calendars/appointments', { ...visit, assigneeId: 'al' })).status).toBe(201)
  expect(alerts.filter((a) => a.kind === 'assigned')).toMatchObject([{ ...toAl, title: 'Zoe gave you an appointment' }])
})

test('a refused change to who is doing a visit tells nobody', async () => {
  const { alerts, call } = await shop()
  expect((await call('PUT', 'calendars/appointments/a1/assignee', { assigneeId: 'out' })).status).toBe(400)
  expect(alerts).toEqual([])
})

test('moving a visit is news for the person doing it, not the contact’s owner', async () => {
  const { db, alerts, call } = await shop()
  await db.query("UPDATE contacts SET owner_id = 'zoe' WHERE id = 'c1'")
  await db.query("UPDATE appointments SET assignee = 'al' WHERE id = 'a1'")
  await call('PATCH', 'calendars/appointments/a1', { startsAt: '2027-01-06T19:00:00.000Z', endsAt: '2027-01-06T20:00:00.000Z' })
  expect(alerts).toMatchObject([{ kind: 'booking_changed', assigneeId: 'al' }])
})

test('cancelling tells the team once; confirming or finishing does not', async () => {
  const { alerts, call } = await shop()
  await call('PATCH', 'calendars/appointments/a1', { status: 'confirmed' })
  expect(alerts).toEqual([])
  await call('PATCH', 'calendars/appointments/a1', { status: 'cancelled' })
  await call('PATCH', 'calendars/appointments/a1', { status: 'cancelled' })
  expect(alerts).toMatchObject([{ kind: 'booking_changed', title: 'Cancelled: Dana Reed' }])
  expect(alerts[0]!.body).toMatch(/^Roof check · Was Tue, Jan 5.*10:00 AM$/)
  expect(alerts[0]!.time).toEqual({ at: '2027-01-05T15:00:00.000Z', timezone: 'America/New_York' })
})

test('a new review says how many stars and what they wrote', async () => {
  const { db, alerts, call } = await shop()
  const request = await new ReviewRequestsRepo(db, 'shop').create({ contactId: 'c1', token: 'tok1' })
  const res = await call('POST', `/api/public/reviews/shop/${request.token}/submit`, { rating: 2, body: 'Showed up late.', name: 'Dana Reed' })
  expect(res.status).toBe(200)
  expect(alerts).toMatchObject([{ kind: 'review', title: '2 star review from Dana Reed', body: 'Showed up late.', target: { screen: 'reviews' } }])
})

test('an AI reply waiting for a yes tells the team what it says', async () => {
  const { db, alerts } = await shop()
  await db.query("INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, body) VALUES ('m1','shop','v1','c1','inbound','sms','twilio','Are you open?')")
  await db.query("UPDATE conversations SET latest_inbound_id = 'm1', assignee = 'al' WHERE id = 'v1'")
  const claude = { createMessage: vi.fn(async () => ({ stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'Yes, until 5.' }] })) }
  const result = await handleAgentReply(
    { db, claude, resolveSecret: () => 'stub', notify: async (a: Alert) => { alerts.push(a) } } as never,
    { locationId: 'shop', conversationId: 'v1', contactId: 'c1', messageId: 'm1' } as never,
  )
  expect(result).toMatchObject({ drafted: true })
  expect(alerts).toMatchObject([{
    kind: 'draft_waiting', title: 'Reply ready for Dana Reed', body: 'Yes, until 5.', assigneeId: 'al',
    target: { screen: 'conversation', id: 'v1', draftId: expect.any(String) },
  }])
})

test('an alert that cannot be raised never breaks the work itself', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { db, call } = await shop(async () => { throw new Error('queue down') })
  expect((await call('PUT', 'contacts/c1/owner', { ownerId: 'al' })).status).toBe(200)
  expect(await db.query("SELECT owner_id FROM contacts WHERE id = 'c1'")).toEqual([{ owner_id: 'al' }])
  expect(log).toHaveBeenCalledOnce()
})

// The person who did it is named on the event, so they are never alerted about their own work.
test.each([
  ['books an appointment', 'appointment_booked', 'POST', 'calendars/appointments',
    { calendarId: 'k1', contactId: 'c1', title: 'Visit', startsAt: '2027-02-05T15:00:00Z', endsAt: '2027-02-05T16:00:00Z' }],
  ['adds a contact', 'contact_created', 'POST', 'contacts', { name: 'New Person' }],
  ['tags a contact', 'tag_added', 'POST', 'contacts/c1/tags', { tag: 'vip' }],
  ['finishes a task', 'task_completed', 'PATCH', 'contacts/c1/tasks/t1', { completed: true }],
  ['adds a deal', 'opportunity_created', 'POST', 'opportunities', { pipelineId: 'p1', stageId: 's1', contactId: 'c1', name: 'Fence' }],
  ['moves a deal', 'deal_stage_changed', 'PATCH', 'opportunities/d1', { stageId: 's2' }],
  ['wins a deal', 'deal_status_changed', 'PATCH', 'opportunities/d1', { status: 'won' }],
  ['records a payment', 'payment_received', 'POST', 'invoices/i1/record-payment', {}],
  ['confirms an assistant change', 'tag_added', 'POST', 'assistant/confirm', { verb: 'tag_contact', params: { contactId: 'c1', tag: 'vip' } }],
])('when someone %s, the event says who did it', async (_what, triggerType, method, path, body) => {
  const { db, events, call } = await shop()
  await db.query("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('s2','shop','p1','Quoted',1)")
  await db.query("INSERT INTO contact_tasks (id, location_id, contact_id, title) VALUES ('t1','shop','c1','Call back')")
  await db.query(
    `INSERT INTO invoices (id, location_id, contact_id, number, status, items)
       VALUES ('i1','shop','c1','INV-1','sent','[{"description":"Visit","quantity":1,"unit_amount":5000}]')`,
  )
  expect((await call(method, path, body)).status).toBeLessThan(300)
  expect(events).toMatchObject([{ triggerType, actorId: 'zoe' }])
})

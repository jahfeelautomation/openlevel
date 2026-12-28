import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, expect, test } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import type { WorkflowEvent } from '../jobs/workflow-dispatcher'
import { type EventRecord, eventKey } from '../lib/event-key'
import type { TriggerType } from '../lib/automation-vocab'
import { alertForEvent } from './from-event'

// Turning a real event into words a person can act on (workflows/app-notifications/CONTEXT.md).

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
let db: PgliteDatabase

beforeEach(async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
  await pg.exec(`
    INSERT INTO locations (id, name, slug) VALUES ('shop','Shop','shop'), ('other','Other','other');
    INSERT INTO operators (id, email, name, role, password_hash) VALUES ('zoe','zoe@example.test','Zoe','owner','x'), ('al','al@example.test','Al','member','x');
    INSERT INTO contacts (id, location_id, name, phones, emails, source, owner_id) VALUES
      ('dana','shop','Dana Reed','{+15555550101}','{dana@example.test}','manual','al'),
      ('anon','shop',NULL,'{+15555550102}','{}','sms',NULL);
    INSERT INTO conversations (id, location_id, contact_id, channel, assignee) VALUES ('c1','shop','dana','sms','zoe'), ('c2','shop','anon','sms',NULL);
  `)
})

const event = (triggerType: TriggerType, record: EventRecord, id: string, over: Partial<WorkflowEvent> = {}): WorkflowEvent => ({
  locationId: 'shop',
  triggerType,
  contactId: 'dana',
  eventKey: eventKey(triggerType, record, id),
  ...over,
})
const addMessage = (id: string, contact: string, conversation: string, body: string | null, over = '') =>
  db.query(
    `INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, body, attachments) VALUES ($1,'shop',$2,$3,'inbound','sms',$4,$5)`,
    [id, conversation, contact, body, over || '[]'],
  )

test('a customer message shows who wrote, what they said, and opens that conversation', async () => {
  await addMessage('m1', 'dana', 'c1', 'Can you come   Tuesday?\nThanks')
  expect(await alertForEvent(db, event('inbound_message', 'message', 'm1'))).toEqual({
    locationId: 'shop', kind: 'message', eventKey: 'inbound_message:message:m1',
    title: 'Dana Reed', body: 'Can you come Tuesday? Thanks',
    target: { screen: 'conversation', id: 'c1' }, assigneeId: 'zoe', actorId: null,
  })
})

test('a message on a conversation nobody has goes to the owner of the contact', async () => {
  await db.query("UPDATE conversations SET assignee = NULL WHERE id = 'c1'")
  await addMessage('m1', 'dana', 'c1', 'Hi')
  expect((await alertForEvent(db, event('inbound_message', 'message', 'm1')))?.assigneeId).toBe('al')
})

test('someone with no name shows as their phone number, and a photo with no words says so', async () => {
  await addMessage('m2', 'anon', 'c2', null, '[{"url":"x"}]')
  expect(await alertForEvent(db, event('inbound_message', 'message', 'm2', { contactId: 'anon' }))).toMatchObject({
    title: '(555) 555-0102', body: 'Sent an attachment',
  })
})

test('a long message is cut short', async () => {
  await addMessage('m1', 'dana', 'c1', 'word '.repeat(100))
  const body = (await alertForEvent(db, event('inbound_message', 'message', 'm1')))?.body ?? ''
  expect(body.length).toBeLessThanOrEqual(160)
  expect(body.endsWith('…')).toBe(true)
})

test('a form lead says which form and how to reach them', async () => {
  await db.query("INSERT INTO forms (id, location_id, name, slug) VALUES ('f1','shop','Free quote','quote')")
  await db.query(`INSERT INTO form_submissions (id, location_id, form_id, contact_id, values) VALUES ('s1','shop','f1','dana','{"name":"Dana"}')`)
  expect(await alertForEvent(db, event('contact_created', 'form_submission', 's1'))).toMatchObject({
    kind: 'new_lead', title: 'New lead: Dana Reed', body: 'Free quote · (555) 555-0101', target: { screen: 'contact', id: 'dana' }, assigneeId: 'al',
  })
})

test('a test form entry alerts nobody', async () => {
  await db.query("INSERT INTO forms (id, location_id, name, slug) VALUES ('f1','shop','Free quote','quote')")
  await db.query(`INSERT INTO form_submissions (id, location_id, form_id, contact_id, values) VALUES ('s1','shop','f1','dana','{"test":"yes"}')`)
  expect(await alertForEvent(db, event('contact_created', 'form_submission', 's1'))).toBeNull()
})

test('a funnel lead names the funnel', async () => {
  await db.query("INSERT INTO funnels (id, location_id, name, slug) VALUES ('fn','shop','Spring offer','spring')")
  await db.query(`INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type) VALUES ('t1','shop','dana','funnel_submission','{"funnel":"spring"}','public')`)
  expect((await alertForEvent(db, event('contact_created', 'funnel_submission', 't1')))?.body).toBe('Spring offer · (555) 555-0101')
})

test('a contact someone added is a new lead, but a first text is only the message alert', async () => {
  const e = event('contact_created', 'contact', 'dana', { actorId: 'zoe' })
  expect(await alertForEvent(db, e)).toMatchObject({ kind: 'new_lead', body: '(555) 555-0101', actorId: 'zoe' })
  await addMessage('m1', 'dana', 'c1', 'Hi')
  expect(await alertForEvent(db, e)).toBeNull()
})

test('a booking shows the time where the business is', async () => {
  await db.query("INSERT INTO calendars (id, location_id, name, timezone) VALUES ('cal','shop','Estimates','America/Los_Angeles')")
  await db.query("INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at) VALUES ('a1','shop','cal','dana','Kitchen estimate','2026-12-30T18:30:00Z','2026-12-30T19:00:00Z')")
  expect(await alertForEvent(db, event('appointment_booked', 'appointment', 'a1'))).toMatchObject({
    kind: 'booking', title: 'Dana Reed booked', body: 'Kitchen estimate · Wed, Dec 30, 10:30 AM', target: { screen: 'appointment', id: 'a1' },
    time: { at: '2026-12-30T18:30:00.000Z', timezone: 'America/Los_Angeles' },
  })
})

test('a booking belongs to the person doing the visit, or else to the contact’s owner', async () => {
  await db.query("INSERT INTO calendars (id, location_id, name) VALUES ('cal','shop','Estimates')")
  await db.query("INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at) VALUES ('a1','shop','cal','dana','Kitchen','2026-12-30T18:30:00Z','2026-12-30T19:30:00Z')")
  await db.query("UPDATE contacts SET owner_id = 'zoe' WHERE id = 'dana'")
  const booked = event('appointment_booked', 'appointment', 'a1')
  expect(await alertForEvent(db, booked)).toMatchObject({ assigneeId: 'zoe' })
  await db.query("UPDATE appointments SET assignee = 'al' WHERE id = 'a1'")
  expect(await alertForEvent(db, booked)).toMatchObject({ assigneeId: 'al' })
})

const addDeal = async () => {
  await db.query("INSERT INTO pipelines (id, location_id, name) VALUES ('p','shop','Sales')")
  await db.query("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name) VALUES ('st1','shop','p','New'), ('st2','shop','p','Quoted')")
  await db.query("INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, value_cents, status, assignee) VALUES ('d1','shop','p','st1','dana','Kitchen',125000,'open','zoe')")
}

test('a deal added, moved, won or lost each say so', async () => {
  await addDeal()
  expect(await alertForEvent(db, event('opportunity_created', 'opportunity', 'd1'))).toMatchObject({
    kind: 'deal_moved', title: 'New deal: Kitchen', body: 'New · $1,250.00', target: { screen: 'deal', id: 'd1' }, assigneeId: 'zoe',
  })
  await db.query("INSERT INTO opportunity_stage_moves (id, location_id, opportunity_id, stage_id, source) VALUES ('mv','shop','d1','st2','person')")
  expect(await alertForEvent(db, event('deal_stage_changed', 'stage_move', 'mv'))).toMatchObject({
    kind: 'deal_moved', title: 'Kitchen moved to Quoted', body: 'Dana Reed · $1,250.00',
  })
  await db.query("INSERT INTO opportunity_status_changes (id, location_id, opportunity_id, status, source) VALUES ('w','shop','d1','won','person'), ('l','shop','d1','lost','person'), ('o','shop','d1','open','person')")
  expect(await alertForEvent(db, event('deal_status_changed', 'status_change', 'w'))).toMatchObject({ kind: 'deal_won', title: 'Deal won: Kitchen' })
  expect(await alertForEvent(db, event('deal_status_changed', 'status_change', 'l'))).toMatchObject({ kind: 'deal_won', title: 'Deal lost: Kitchen' })
  expect(await alertForEvent(db, event('deal_status_changed', 'status_change', 'o'))).toBeNull()
})

test('a payment and a signed proposal show the money', async () => {
  await db.query(`INSERT INTO invoices (id, location_id, contact_id, number, status, items) VALUES ('i1','shop','dana','1007','paid','[{"description":"Job","quantity":2,"unit_amount":5000}]')`)
  expect(await alertForEvent(db, event('payment_received', 'invoice', 'i1'))).toMatchObject({
    kind: 'payment', title: '$100.00 paid', body: 'Dana Reed · Invoice 1007', target: { screen: 'invoice', id: 'i1' },
  })
  await db.query(`INSERT INTO proposals (id, location_id, contact_id, title, slug, signer_name, content) VALUES ('pr','shop','dana','Kitchen remodel','k','Dana R','{"line_items":[{"description":"Job","quantity":1,"unit_amount":900000}]}')`)
  expect(await alertForEvent(db, event('proposal_signed', 'proposal', 'pr'))).toMatchObject({
    kind: 'proposal_signed', title: 'Dana R signed', body: 'Kitchen remodel · $9,000.00', target: { screen: 'proposal', id: 'pr' },
  })
})

test('a missed call and a voicemail say who, and a voicemail says what', async () => {
  await db.query("INSERT INTO calls (id, location_id, contact_id, direction, from_number, status, provider, transcript) VALUES ('k1','shop','dana','inbound','+15555550101','no-answer','twilio',NULL), ('k2','shop','dana','inbound','+15555550101','voicemail','twilio','Please call me back')")
  expect(await alertForEvent(db, event('call_missed', 'call', 'k1'))).toMatchObject({
    kind: 'missed_call', title: 'Missed call: Dana Reed', body: '(555) 555-0101', target: { screen: 'contact', id: 'dana' },
  })
  expect(await alertForEvent(db, event('voicemail_left', 'call', 'k2'))).toMatchObject({
    kind: 'voicemail', title: 'Voicemail: Dana Reed', body: 'Please call me back',
  })
})

test('a text that did not go through says who missed it', async () => {
  await db.query("INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, body) VALUES ('m9','shop','c1','dana','outbound','sms','On my way')")
  expect(await alertForEvent(db, event('text_failed', 'message', 'm9'))).toMatchObject({
    kind: 'message_failed', title: 'Text to Dana Reed did not send', body: 'On my way', target: { screen: 'conversation', id: 'c1' },
  })
})

test('events nobody needs a buzz for make no alert', async () => {
  for (const [t, r] of [['call_received', 'call'], ['tag_added', 'tag_add'], ['trigger_link_clicked', 'trigger_link_click'], ['task_completed', 'task_completion'], ['survey_submitted', 'survey_submission']] as const)
    expect(await alertForEvent(db, event(t, r, 'x'))).toBeNull()
})

test('a record that is gone, or belongs to another business, makes no alert', async () => {
  await addMessage('m1', 'dana', 'c1', 'Hi')
  expect(await alertForEvent(db, event('inbound_message', 'message', 'nope'))).toBeNull()
  expect(await alertForEvent(db, event('inbound_message', 'message', 'm1', { locationId: 'other' }))).toBeNull()
})

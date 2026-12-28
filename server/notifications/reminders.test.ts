import { beforeEach, expect, test } from 'vitest'
import { sendReminders } from './reminders'
import { type AlertSettings, saveSettings } from './settings'
import { openTestShop } from './test-shop'

// How this works in plain words: workflows/app-notifications/CONTEXT.md
let shop: Awaited<ReturnType<typeof openTestShop>>
beforeEach(async () => {
  shop = await openTestShop()
  const { db } = shop
  await db.query("INSERT INTO contacts (id, location_id, name, phones, owner_id) VALUES ('c1','shop','Dana Reed','{+15555550101}','al')")
  await db.query("INSERT INTO calendars (id, location_id, name) VALUES ('k1','shop','Visits')")
})

/** Runs the reminders at one moment and says who was buzzed. New York is five hours behind UTC in January. */
async function at(time: string) {
  shop.sent.length = 0
  await sendReminders({ db: shop.db, push: shop.push, now: () => new Date(time) })
  return shop.sent.map((m) => `${m.to} ${m.data.kind}: ${m.title} | ${m.body}`)
}
const choose = (who: string, settings: AlertSettings) => saveSettings(shop.db, who, settings)
/** Leaves only the kind under test on. */
const only = async (kind: 'booking_reminder' | 'task_due' | 'daily_summary', extra: AlertSettings = {}) => {
  const off = { push: false, bell: false }
  const kinds = { booking_reminder: off, task_due: off, daily_summary: off, [kind]: {} }
  for (const who of ['zoe', 'al']) await choose(who, { ...extra, kinds })
}
const visit = (id: string, startsAt: string, status = 'scheduled', contact: string | null = 'c1') =>
  shop.db.query(
    `INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, status, location_text)
     VALUES ($1,'shop','k1',$4,'Roof check',$2::timestamptz,$2::timestamptz + interval '1 hour',$3,'12 Oak St')`,
    [id, startsAt, status, contact],
  )
const task = (id: string, dueAt: string | null, assignee: string | null, done = false) =>
  shop.db.query(
    `INSERT INTO contact_tasks (id, location_id, contact_id, title, due_at, assignee, completed_at)
     VALUES ($1,'shop','c1','Send the estimate',$2,$3,$4)`,
    [id, dueAt, assignee, done ? '2027-01-04T00:00:00Z' : null],
  )

test('reminds the team half an hour before an appointment, once', async () => {
  await only('booking_reminder')
  await visit('a1', '2027-01-05T15:00:00Z')
  expect(await at('2027-01-05T14:29:00Z')).toEqual([])
  expect(await at('2027-01-05T14:30:00Z')).toEqual([
    'Tok[al] booking_reminder: Dana Reed at 10:00 AM | Roof check · 12 Oak St',
    'Tok[zoe] booking_reminder: Dana Reed at 10:00 AM | Roof check · 12 Oak St',
  ])
  expect(shop.sent[0]?.data).toMatchObject({ screen: 'appointment', id: 'a1', locationId: 'shop' })
  expect(await at('2027-01-05T14:31:00Z')).toEqual([])
})

test('each person picks how early the appointment reminder comes', async () => {
  await only('booking_reminder')
  await choose('zoe', { remindBefore: 120, kinds: { daily_summary: { push: false, bell: false } } })
  await visit('a1', '2027-01-05T15:00:00Z')
  expect(await at('2027-01-05T13:00:00Z')).toHaveLength(1)
  expect(shop.sent[0]?.to).toBe('Tok[zoe]')
  await at('2027-01-05T14:30:00Z')
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[al]'])
})

test('a moved appointment is reminded again at its new time', async () => {
  await only('booking_reminder')
  await visit('a1', '2027-01-05T15:00:00Z')
  expect(await at('2027-01-05T14:30:00Z')).toHaveLength(2)
  await shop.db.query("UPDATE appointments SET starts_at = '2027-01-05T18:00:00Z', ends_at = '2027-01-05T19:00:00Z' WHERE id = 'a1'")
  expect(await at('2027-01-05T17:30:00Z')).toHaveLength(2)
})

test('no reminder for a cancelled, finished or already started appointment', async () => {
  await only('booking_reminder')
  await visit('a1', '2027-01-05T15:00:00Z', 'cancelled')
  await visit('a2', '2027-01-05T15:00:00Z', 'completed')
  await visit('a3', '2027-01-05T14:40:00Z')
  expect(await at('2027-01-05T14:45:00Z')).toEqual([])
})

test('an appointment with no contact still gets a useful reminder', async () => {
  await only('booking_reminder')
  await visit('a1', '2027-01-05T15:00:00Z', 'confirmed', null)
  expect((await at('2027-01-05T14:30:00Z'))[0]).toBe('Tok[al] booking_reminder: Roof check at 10:00 AM | 12 Oak St')
})

test('the person doing the visit is reminded, even when the contact is someone else’s', async () => {
  await only('booking_reminder', { onlyMine: true })
  await visit('a1', '2027-01-05T15:00:00Z')
  await shop.db.query("UPDATE appointments SET assignee = 'zoe' WHERE id = 'a1'")
  await at('2027-01-05T14:30:00Z')
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[zoe]'])
})

test('people who only want their own work are reminded only about their own contacts', async () => {
  await only('booking_reminder', { onlyMine: true })
  await visit('a1', '2027-01-05T15:00:00Z')
  await at('2027-01-05T14:30:00Z')
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[al]'])
})

test('a task due on a day buzzes its owner at nine in the morning on their own clock', async () => {
  await only('task_due')
  await task('t1', '2027-01-05T12:00:00Z', 'al')
  expect(await at('2027-01-05T13:59:00Z')).toEqual([])
  expect(await at('2027-01-05T14:00:00Z')).toEqual(['Tok[al] task_due: Task due today | Send the estimate · Dana Reed'])
  expect(shop.sent[0]?.data).toMatchObject({ screen: 'task', id: 't1', contactId: 'c1' })
  expect(await at('2027-01-05T15:00:00Z')).toEqual([])

  await only('task_due', { timezone: 'America/Los_Angeles' })
  await task('t2', '2027-01-06T12:00:00Z', 'al')
  expect(await at('2027-01-06T16:59:00Z')).toEqual([])
  expect(await at('2027-01-06T17:00:00Z')).toHaveLength(1)
})

test('a task with a real time buzzes at that time', async () => {
  await only('task_due')
  await task('t1', '2027-01-05T20:30:00Z', 'al')
  expect(await at('2027-01-05T20:29:00Z')).toEqual([])
  expect(await at('2027-01-05T20:30:00Z')).toEqual(['Tok[al] task_due: Task due now | Send the estimate · Dana Reed'])
})

test('a task nobody owns goes to the team, but not to people who only want their own', async () => {
  await only('task_due')
  await choose('al', { onlyMine: true })
  await task('t1', '2027-01-05T12:00:00Z', null)
  await at('2027-01-05T14:00:00Z')
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[zoe]'])
})

test('finished tasks and tasks from days ago stay quiet', async () => {
  await only('task_due')
  await task('t1', '2027-01-05T12:00:00Z', 'al', true)
  await task('t2', '2027-01-02T12:00:00Z', 'al')
  expect(await at('2027-01-05T14:00:00Z')).toEqual([])
})

test('the morning summary counts what is on that person today, once a day', async () => {
  await only('daily_summary')
  await visit('a1', '2027-01-05T15:00:00Z')
  await visit('a2', '2027-01-06T04:30:00Z') // 11:30 PM today in New York
  await visit('a3', '2027-01-06T15:00:00Z')
  await visit('a4', '2027-01-05T16:00:00Z', 'cancelled')
  await task('t1', '2027-01-05T12:00:00Z', 'al')
  await task('t2', '2027-01-02T12:00:00Z', 'al')
  await task('t3', '2027-01-03T12:00:00Z', null)
  await task('t4', '2027-01-05T12:00:00Z', 'zoe', true)
  expect(await at('2027-01-05T12:59:00Z')).toEqual([])
  expect(await at('2027-01-05T13:00:00Z')).toEqual([
    'Tok[al] daily_summary: Today at Shop | 2 appointments · 1 task due · 2 overdue',
    'Tok[zoe] daily_summary: Today at Shop | 2 appointments · 1 overdue',
  ])
  expect(shop.sent[0]?.data).toMatchObject({ screen: 'today', locationId: 'shop' })
  expect(await at('2027-01-05T13:01:00Z')).toEqual([])
  expect(await at('2027-01-06T13:00:00Z')).toHaveLength(2)
})

test('with only mine on, the summary counts a visit for the person doing it', async () => {
  await only('daily_summary', { onlyMine: true })
  await visit('a1', '2027-01-05T15:00:00Z')
  await visit('a2', '2027-01-05T17:00:00Z')
  await shop.db.query("UPDATE appointments SET assignee = 'zoe' WHERE id = 'a1'")
  expect(await at('2027-01-05T13:00:00Z')).toEqual([
    'Tok[al] daily_summary: Today at Shop | 1 appointment',
    'Tok[zoe] daily_summary: Today at Shop | 1 appointment',
  ])
})

test('the summary counts people still waiting for a reply', async () => {
  await only('daily_summary')
  await shop.db.query("INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, latest_inbound_id) VALUES ('v1','shop','c1','sms','x','v1','m1')")
  await shop.db.query("INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, body, author_type) VALUES ('m1','shop','v1','c1','inbound','sms','x','Hi','contact')")
  expect((await at('2027-01-05T13:00:00Z'))[0]).toBe('Tok[al] daily_summary: Today at Shop | 1 waiting for a reply')
})

test('an empty day sends no summary, and a late restart does not send one at night', async () => {
  await only('daily_summary')
  expect(await at('2027-01-05T13:00:00Z')).toEqual([])
  await task('t1', '2027-01-05T12:00:00Z', 'al')
  expect(await at('2027-01-05T23:00:00Z')).toEqual([])
})

test('each person picks the summary time', async () => {
  await only('daily_summary', { summaryAt: '06:30' })
  await task('t1', '2027-01-05T12:00:00Z', 'al')
  expect(await at('2027-01-05T11:29:00Z')).toEqual([])
  expect(await at('2027-01-05T11:30:00Z')).toHaveLength(1)
})

test('one broken alert does not stop the others', async () => {
  await only('task_due')
  await task('t1', '2027-01-05T12:00:00Z', 'al')
  await task('t2', '2027-01-05T12:00:00Z', 'zoe')
  let calls = 0
  const push: typeof shop.push = async (m) => {
    if (++calls === 1) throw new Error('Expo push 500')
    return shop.push(m)
  }
  await expect(sendReminders({ db: shop.db, push, now: () => new Date('2027-01-05T14:00:00Z') })).rejects.toThrow('Expo push 500')
  expect(shop.sent).toHaveLength(1)
  // The next run retries only the one that failed.
  expect(await at('2027-01-05T14:01:00Z')).toHaveLength(1)
})

test('a reminder reads on each person’s own clock, like the app does', async () => {
  await only('booking_reminder')
  const off = { push: false, bell: false }
  await choose('al', { timezone: 'America/Los_Angeles', kinds: { task_due: off, daily_summary: off } })
  await visit('a1', '2027-01-05T15:00:00Z')
  const said = await at('2027-01-05T14:30:00Z')
  expect(said.find((s) => s.startsWith('Tok[al]'))).toContain('Dana Reed at 7:00 AM')
  expect(said.find((s) => s.startsWith('Tok[zoe'))).toContain('Dana Reed at 10:00 AM')
})

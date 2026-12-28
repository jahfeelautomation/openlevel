import { expect, test, vi } from 'vitest'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { markDealtWith } from './dealt-with'
import { deliverAlert } from './deliver'
import { sendSnoozed } from './snooze'
import { openTestShop } from './test-shop'

// "Remind me in an hour" (workflows/app-notifications/CONTEXT.md).

const SECRET = 'test-session'
const minutes = (n: number) => new Date(Date.now() + n * 60_000)

async function shop() {
  const { db, sent, push } = await openTestShop()
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, push })
  const post = (path: string, body: unknown, who = 'zoe') =>
    app.request(`/api/notifications/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` },
      body: JSON.stringify(body),
    })
  await deliverAlert({ db, push }, {
    locationId: 'shop', kind: 'message', eventKey: 'm1', title: 'Dana Reed', body: 'Are you coming?',
    target: { screen: 'conversation', id: 'v1' },
  })
  sent.length = 0
  const [mine] = await db.query<{ id: string }>("SELECT id FROM notifications WHERE operator_id = 'zoe'")
  const id = mine!.id
  const snooze = async () => {
    expect((await post('snooze', { id })).status).toBe(200)
    sent.length = 0
  }
  const sweep = (after: number, send = push) => sendSnoozed({ db, push: send, now: () => minutes(after) })
  return { db, sent, push, post, id, snooze, sweep }
}

test('the same alert comes back after an hour, once, to the person who asked', async () => {
  const { sent, id, snooze, sweep } = await shop()
  await snooze()
  await sweep(58)
  expect(sent).toEqual([])
  await sweep(61)
  expect(sent).toMatchObject([{
    to: 'Tok[zoe]', title: 'Dana Reed', body: 'Are you coming?', channelId: 'message', categoryId: 'message',
    data: { screen: 'conversation', id: 'v1', locationId: 'shop', kind: 'message', notificationId: id },
  }])
  await sweep(62)
  expect(sent).toHaveLength(1)
})

test('pressing it takes the alert off that person\'s other phones and leaves it unread', async () => {
  const { db, sent, post, id } = await shop()
  await post('snooze', { id })
  expect(sent).toMatchObject([{ to: 'Tok[zoe]', contentAvailable: true, data: { gone: [id], unread: 1 } }])
  expect(await db.query('SELECT 1 FROM notifications WHERE read_at IS NULL')).toHaveLength(2)
})

test('no reminder once the customer has been answered', async () => {
  const { db, sent, push, snooze, sweep } = await shop()
  await snooze()
  await markDealtWith({ db, push }, { locationId: 'shop', id: 'v1' })
  sent.length = 0
  await sweep(61)
  expect(sent).toEqual([])
})

test('no reminder once answered, even when it had been opened first', async () => {
  const { db, sent, push, snooze, sweep } = await shop()
  await snooze()
  await markDealtWith({ db, push }, { locationId: 'shop', id: 'v1', only: 'zoe' })
  await markDealtWith({ db, push }, { locationId: 'shop', id: 'v1' })
  sent.length = 0
  await sweep(61)
  expect(sent).toEqual([])
})

test('only looking at it still brings the reminder, and it is unread again', async () => {
  const { db, sent, push, snooze, sweep } = await shop()
  await snooze()
  await markDealtWith({ db, push }, { locationId: 'shop', id: 'v1', only: 'zoe' })
  sent.length = 0
  await sweep(61)
  expect(sent).toMatchObject([{ to: 'Tok[zoe]', badge: 1 }])
})

test.each(['read', 'clear'])('no reminder after "%s"', async (path) => {
  const { sent, post, id, snooze, sweep } = await shop()
  await snooze()
  await post(path, { ids: [id] })
  sent.length = 0
  await sweep(61)
  expect(sent).toEqual([])
})

test('a reminder that could not go out is tried again', async () => {
  const { sent, snooze, sweep } = await shop()
  await snooze()
  await expect(sweep(61, async () => { throw new Error('no internet') })).rejects.toThrow('no internet')
  await sweep(62)
  expect(sent).toHaveLength(1)
})

test('nobody can snooze someone else\'s alert, and leaving the business ends it', async () => {
  const { db, sent, post, id, snooze, sweep } = await shop()
  expect((await post('snooze', { id }, 'al')).status).toBe(404)
  await snooze()
  await db.query("DELETE FROM operator_locations WHERE operator_id = 'zoe'")
  await sweep(61)
  expect(sent).toEqual([])
  vi.restoreAllMocks()
})

test('one reminder that cannot go out does not hold up the others', async () => {
  const { db, sent, push, snooze, sweep } = await shop()
  await snooze()
  await db.query(
    `INSERT INTO notifications (id, operator_id, location_id, kind, event_key, title, remind_at)
     VALUES ('first', 'al', 'shop', 'message', 'm0', 'Broken', now())`)
  await sweep(61, async (messages) => {
    if (messages[0]?.title === 'Broken') throw new Error('refused')
    return push(messages)
  }).catch(() => {})
  expect(sent.map((m) => m.title)).toEqual(['Dana Reed'])
  await sweep(62)
  expect(sent.map((m) => m.title)).toEqual(['Dana Reed', 'Broken'])
})

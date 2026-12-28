import { beforeEach, expect, test } from 'vitest'
import { createSession } from '../lib/session'
import { createApp } from '../index'
import { deliverAlert } from '../notifications/deliver'
import type { PushMessage, PushTicket } from '../notifications/expo-push'
import { openTestShop } from '../notifications/test-shop'
import { SESSION_COOKIE } from '../middleware/auth'

const SECRET = 'test-secret'
let shop: Awaited<ReturnType<typeof openTestShop>>
let push: (messages: PushMessage[]) => Promise<PushTicket[]>

beforeEach(async () => {
  shop = await openTestShop()
  push = shop.push
})

const call = async (method: string, path: string, body?: unknown, who = 'zoe') => {
  const app = createApp({ db: shop.db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false, push: (m) => push(m) })
  const res = await app.request(`/api/notifications${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(who ? { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json().catch(() => null)) as any }
}

const alert = (key: string, at = '2027-01-05T15:00:00Z', locationId = 'shop') =>
  deliverAlert(
    { db: shop.db, push: shop.push, now: () => new Date(at) },
    { locationId, kind: 'message', eventKey: key, title: `From ${key}`, body: 'Hi', target: { screen: 'conversation', id: 'v1' } },
  )

test('the bell needs a signed-in person', async () => {
  expect((await call('GET', '', undefined, '')).status).toBe(401)
})

test('lists my alerts, newest first, with the business name and unread count', async () => {
  await alert('a', '2027-01-05T15:00:00Z')
  await alert('b', '2027-01-05T16:00:00Z')
  const { body } = await call('GET', '')
  expect(body.unread).toBe(2)
  expect(body.items.map((i: any) => i.title)).toEqual(['From b', 'From a'])
  expect(body.items[0]).toMatchObject({
    kind: 'message', body: 'Hi', locationId: 'shop', locationName: 'Shop',
    target: { screen: 'conversation', id: 'v1' }, readAt: null,
  })
})

test('covers every business the person belongs to', async () => {
  await shop.db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('zoe','other')")
  await alert('a')
  await alert('b', '2027-01-05T16:00:00Z', 'other')
  expect((await call('GET', '')).body.items.map((i: any) => i.locationId)).toEqual(['other', 'shop'])
})

test('hides alerts from a business the person was removed from', async () => {
  await alert('a')
  await shop.db.query("DELETE FROM operator_locations WHERE operator_id = 'zoe'")
  expect((await call('GET', '')).body).toMatchObject({ items: [], unread: 0 })
})

test('pages back without skipping alerts that arrived at the same moment', async () => {
  for (const key of ['a', 'b', 'c']) await alert(key)
  const first = (await call('GET', '?limit=2')).body
  const second = (await call('GET', `?limit=2&before=${first.next}`)).body
  const titles = [...first.items, ...second.items].map((i: any) => i.title).sort()
  expect(titles).toEqual(['From a', 'From b', 'From c'])
  expect(second.next).toBeNull()
})

test('marks some alerts read, but never another person\'s', async () => {
  await alert('a')
  await alert('b')
  const mine = (await call('GET', '')).body.items
  const als = (await call('GET', '', undefined, 'al')).body.items
  const { body } = await call('POST', '/read', { ids: [mine[0].id, als[0].id] })
  expect(body.unread).toBe(1)
  expect((await call('GET', '', undefined, 'al')).body.unread).toBe(2)
})

test('marks everything read', async () => {
  await alert('a')
  await alert('b')
  expect((await call('POST', '/read', {})).body.unread).toBe(0)
  expect((await call('GET', '')).body.items).toHaveLength(2)
})

test('clearing takes alerts out of the bell and the count', async () => {
  await alert('a')
  await alert('b')
  const { items } = (await call('GET', '')).body
  expect((await call('POST', '/clear', { ids: [items[0].id] })).body.unread).toBe(1)
  expect((await call('GET', '')).body.items).toHaveLength(1)
  await call('POST', '/clear', {})
  expect((await call('GET', '')).body.items).toEqual([])
})

test('settings start empty and list every kind of alert the app can show', async () => {
  const { body } = await call('GET', '/settings')
  expect(body.settings).toEqual({})
  expect(body.kinds.find((k: any) => k.kind === 'new_lead')).toEqual({
    kind: 'new_lead', label: 'New leads', group: 'Leads and deals', sound: 'lead.wav',
  })
  expect(body.kinds.some((k: any) => k.kind === 'test')).toBe(false)
})

test('saved settings are used for the next alert', async () => {
  const settings = {
    timezone: 'America/Chicago', onlyMine: false, quiet: { from: '21:00', to: '07:00' }, kinds: { message: { push: false } },
  }
  expect((await call('PUT', '/settings', settings)).status).toBe(200)
  expect((await call('GET', '/settings')).body.settings).toEqual(settings)
  await alert('a')
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[al]'])
  expect((await call('GET', '')).body.unread).toBe(1)
})

test.each([
  [{ timezone: 'Mars/Base' }],
  [{ remindBefore: 0 }],
  [{ summaryAt: '8am' }],
  [{ quiet: { from: '9pm', to: '07:00' } }],
  [{ quiet: { from: '25:00', to: '07:00' } }],
  [{ kinds: { nonsense: { push: false } } }],
])('refuses settings that make no sense: %j', async (settings) => {
  expect((await call('PUT', '/settings', settings)).status).toBe(400)
})

test('the test alert really goes to my phone, even in quiet hours', async () => {
  await call('PUT', '/settings', { quiet: { from: '00:00', to: '23:59' }, kinds: { test: { push: false } } })
  const { status, body } = await call('POST', '/test', { token: 'Tok[zoe]' })
  expect(status).toBe(200)
  expect(body).toEqual({ phones: 1, sent: 1, problem: null })
  expect(shop.sent).toEqual([expect.objectContaining({ to: 'Tok[zoe]', channelId: 'test', title: 'Test alert' })])
})

test('the test alert says when this phone is not set up', async () => {
  const { body } = await call('POST', '/test', { token: 'Tok[al]' })
  expect(body).toEqual({ phones: 0, sent: 0, problem: 'not_registered' })
  expect(shop.sent).toEqual([])
})

test('the test alert reports what the push service answered, and forgets a dead phone', async () => {
  push = async () => [{ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }]
  expect((await call('POST', '/test', { token: 'Tok[zoe]' })).body).toEqual({ phones: 1, sent: 0, problem: 'DeviceNotRegistered' })
  expect(await shop.db.query("SELECT 1 FROM push_tokens WHERE token = 'Tok[zoe]'")).toEqual([])
})

test('the test alert says when the push service cannot be reached', async () => {
  push = async () => { throw new Error('Expo push 503') }
  expect((await call('POST', '/test', { token: 'Tok[zoe]' })).body).toEqual({ phones: 1, sent: 0, problem: 'unreachable' })
})

test('reading or clearing an alert takes it off my phones and fixes the number on the icon', async () => {
  await alert('a')
  await alert('b')
  const [first] = (await call('GET', '')).body.items
  shop.sent.length = 0
  await call('POST', '/read', { ids: [first.id] })
  const mine = shop.sent.filter((m) => m.to.startsWith('Tok[zoe'))
  expect(mine.length).toBe(shop.sent.length)
  expect(mine[0]).toEqual({ to: mine[0]!.to, contentAvailable: true, badge: 1, data: { gone: [first.id], unread: 1 } })
  shop.sent.length = 0
  await call('POST', '/clear', {})
  expect(shop.sent[0]).toMatchObject({ badge: 0, data: { gone: 'all', unread: 0 } })
})

test('reading an alert still works when the phones cannot be reached', async () => {
  await alert('a')
  push = async () => { throw new Error('down') }
  expect(await call('POST', '/read', {})).toEqual({ status: 200, body: { unread: 0 } })
})

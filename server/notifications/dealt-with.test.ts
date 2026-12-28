import { afterEach, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { deliverAlert } from './deliver'
import type { AlertKind, AlertTarget } from './kinds'
import { openTestShop } from './test-shop'

// An alert goes away once it is dealt with, for everyone it was sent to (workflows/app-notifications/CONTEXT.md).

const SECRET = 'test-session'
const chat: AlertTarget = { screen: 'conversation', id: 'v1' }

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

async function shop({ sends = true, phones = true } = {}) {
  const { db, sent, push } = await openTestShop()
  vi.stubEnv('SHOP_CHATWOOT', 'made-up')
  await db.query("INSERT INTO contacts (id, location_id, name, phones) VALUES ('c1','shop','Dana Reed','{+15555550101}')")
  await db.query(
    `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id)
       VALUES ('v1','shop','c1','sms','chatwoot','x1'), ('v2','shop','c1','sms','chatwoot','x2')`,
  )
  await db.query("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('ch1','shop','chatwoot','1',$1)", [
    JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'SHOP_CHATWOOT' }),
  ])
  await db.query(
    "INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, body, status) VALUES ('m1','shop','v1','c1','inbound','Hi','received')",
  )
  await db.query("INSERT INTO reply_drafts (id, location_id, conversation_id, inbound_message_id, draft_text) VALUES ('r1','shop','v1','m1','Hello')")
  await db.query("UPDATE conversations SET latest_inbound_id = 'm1' WHERE id = 'v1'")
  await db.query("INSERT INTO contact_tasks (id, location_id, contact_id, title) VALUES ('t1','shop','c1','Call back')")
  const app = createApp({
    db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false,
    push: async (messages) => { if (!phones) throw new Error('no internet'); return push(messages) },
    sendMessage: async () => { if (!sends) throw new Error('no answer'); return { externalId: 'e1' } },
  })
  const call = async (method: string, path: string, body: unknown = {}, who = 'zoe') =>
    (await app.request(path.startsWith('/') ? path : `/api/loc/shop/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` },
      body: JSON.stringify(body),
    })).status
  const alert = async (kind: AlertKind, target: AlertTarget, eventKey = `${kind}-${target.id}`) => {
    await deliverAlert({ db, push }, { locationId: 'shop', kind, eventKey, title: kind, body: '', target })
    sent.length = 0
  }
  /** Alerts still waiting for someone, as "person kind target". */
  const waiting = async () =>
    (await db.query<{ line: string }>(
      `SELECT operator_id || ' ' || kind || ' ' || (target->>'id') AS line FROM notifications WHERE read_at IS NULL ORDER BY 1`,
    )).map((r) => r.line)
  return { db, sent, call, alert, waiting }
}

test('answering a customer takes the message and the unused AI reply off everyone\'s phone', async () => {
  const { sent, call, alert, waiting } = await shop()
  await alert('message', chat)
  await alert('draft_waiting', { ...chat, draftId: 'r1' })
  await alert('message', { screen: 'conversation', id: 'v2' })
  expect(await call('POST', 'conversations/v1/messages', { body: 'On my way' })).toBe(200)
  expect(await waiting()).toEqual(['al message v2', 'zoe message v2'])
  expect(sent.map((m) => m.to).sort()).toEqual(['Tok[al]', 'Tok[zoe]'])
  for (const m of sent) {
    expect(m).toMatchObject({ contentAvailable: true, badge: 1, data: { unread: 1 } })
    expect((m.data as { gone: string[] }).gone).toHaveLength(2)
    expect(m.title).toBeUndefined()
  }
})

test('sending the AI reply does the same', async () => {
  const { call, alert, waiting } = await shop()
  await alert('message', chat)
  await alert('draft_waiting', { ...chat, draftId: 'r1' })
  expect(await call('POST', 'conversations/v1/reply-drafts/r1/approve', { text: 'Hello' })).toBe(200)
  expect(await waiting()).toEqual([])
})

test('turning down the AI reply leaves the customer\'s message waiting', async () => {
  const { call, alert, waiting } = await shop()
  await alert('message', chat)
  await alert('draft_waiting', { ...chat, draftId: 'r1' })
  expect(await call('POST', 'conversations/v1/reply-drafts/r1/reject')).toBe(200)
  expect(await waiting()).toEqual(['al message v1', 'zoe message v1'])
})

test('an answer that may not have gone out keeps the alerts', async () => {
  const { call, alert, waiting } = await shop({ sends: false })
  await alert('message', chat)
  expect(await call('POST', 'conversations/v1/messages', { body: 'On my way' })).toBe(202)
  expect(await waiting()).toEqual(['al message v1', 'zoe message v1'])
})

test('finishing a task takes its alerts away, but other changes to it do not', async () => {
  const { call, alert, waiting } = await shop()
  await alert('task_due', { screen: 'task', id: 't1', contactId: 'c1' })
  expect(await call('PATCH', 'contacts/c1/tasks/t1', { title: 'Call Dana back' })).toBe(200)
  expect(await waiting()).toHaveLength(2)
  expect(await call('PATCH', 'contacts/c1/tasks/t1', { completed: true })).toBe(200)
  expect(await waiting()).toEqual([])
})

test('opening something marks only my own alerts about it', async () => {
  const { sent, call, alert, waiting } = await shop()
  await alert('message', chat)
  await alert('assigned', chat)
  await alert('message', { screen: 'conversation', id: 'v2' })
  await alert('new_lead', { screen: 'contact', id: 'v1' })
  const about = { locationId: 'shop', screen: 'conversation', id: 'v1' }
  expect(await call('POST', '/api/notifications/read', { about })).toBe(200)
  expect((await waiting()).filter((line) => line.startsWith('zoe'))).toEqual(['zoe message v2', 'zoe new_lead v1'])
  expect((await waiting()).filter((line) => line.startsWith('al'))).toHaveLength(4)
  expect(sent.map((m) => [m.to, m.badge])).toEqual([['Tok[zoe]', 2]])
})

test('nothing is sent to a phone when there was nothing to take away', async () => {
  const { sent, call } = await shop()
  await call('POST', '/api/notifications/read', { about: { locationId: 'shop', screen: 'conversation', id: 'v1' } })
  await call('POST', 'conversations/v1/messages', { body: 'On my way' })
  expect(sent).toEqual([])
})

test('a reply still counts as sent when the phones cannot be reached', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { call, alert, waiting } = await shop({ phones: false })
  await alert('message', chat)
  expect(await call('POST', 'conversations/v1/messages', { body: 'On my way' })).toBe(200)
  expect(await waiting()).toEqual([])
})

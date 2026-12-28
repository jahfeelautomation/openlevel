import { expect, test } from 'vitest'
import { deliverAlert } from './deliver'
import { type PushReceipts, fetchExpoReceipts } from './expo-push'
import { checkReceipts } from './receipts'
import { openTestShop } from './test-shop'

// Far ahead, so a phone saved while the test runs is always older than the alert.
const T0 = new Date('2099-01-05T15:00:00Z')
const later = (minutes: number) => () => new Date(T0.getTime() + minutes * 60_000)

async function shopWithOneAlert() {
  const shop = await openTestShop()
  await deliverAlert(
    { db: shop.db, push: shop.push, now: () => T0 },
    { locationId: 'shop', kind: 'message', eventKey: 'm1', title: 'Dana', body: 'Hi', target: { screen: 'conversation', id: 'v1' } },
  )
  const phones = async () => (await shop.db.query<{ token: string }>('SELECT token FROM push_tokens ORDER BY token')).map((r) => r.token)
  const waiting = async () => (await shop.db.query<{ n: number }>('SELECT count(*)::int AS n FROM push_receipts'))[0]?.n
  return { ...shop, phones, waiting }
}

test('a phone that dropped the app is forgotten once Apple or Google says so', async () => {
  const { db, phones, waiting } = await shopWithOneAlert()
  const asked: string[][] = []
  const receipts: PushReceipts = async (ids) => {
    asked.push(ids)
    return {
      'ticket-Tok[al]': { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
      'ticket-Tok[zoe]': { status: 'ok' },
    }
  }
  await checkReceipts({ db, receipts, now: later(5) })
  expect(asked).toEqual([]) // too early, the answer is not ready yet
  await checkReceipts({ db, receipts, now: later(16) })
  expect(asked.map((ids) => [...ids].sort())).toEqual([['ticket-Tok[al]', 'ticket-Tok[zoe]']])
  expect(await phones()).toEqual(['Tok[out]', 'Tok[zoe]'])
  expect(await waiting()).toBe(0)
})

test('a phone that signed in again after the alert is kept', async () => {
  const { db, phones } = await shopWithOneAlert()
  await db.query("UPDATE push_tokens SET updated_at = '2099-01-05T15:10:00Z' WHERE token = 'Tok[al]'")
  const receipts: PushReceipts = async () => ({ 'ticket-Tok[al]': { status: 'error', details: { error: 'DeviceNotRegistered' } } })
  await checkReceipts({ db, receipts, now: later(16) })
  expect(await phones()).toContain('Tok[al]')
})

test('answers that are not ready are asked for again, then dropped after a day', async () => {
  const { db, waiting } = await shopWithOneAlert()
  const receipts: PushReceipts = async () => ({})
  await checkReceipts({ db, receipts, now: later(16) })
  expect(await waiting()).toBe(2)
  await checkReceipts({ db, receipts, now: later(25 * 60) })
  expect(await waiting()).toBe(0)
})

test('other push problems are logged and the phone stays', async () => {
  const { db, phones } = await shopWithOneAlert()
  const logged: unknown[][] = []
  const receipts: PushReceipts = async () => ({ 'ticket-Tok[al]': { status: 'error', details: { error: 'InvalidCredentials' } } })
  await checkReceipts({ db, receipts, now: later(16), log: (...args) => logged.push(args) })
  expect(await phones()).toContain('Tok[al]')
  expect(JSON.stringify(logged)).toContain('InvalidCredentials')
  expect(JSON.stringify(logged)).not.toContain('Tok[')
})

test('asks Expo with the ticket ids and fails loudly when Expo refuses', async () => {
  const calls: { url: string; body: unknown }[] = []
  const ok = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    return Response.json({ data: { a: { status: 'ok' } } })
  }) as unknown as typeof fetch
  expect(await fetchExpoReceipts(['a'], ok)).toEqual({ a: { status: 'ok' } })
  expect(calls).toEqual([{ url: 'https://exp.host/--/api/v2/push/getReceipts', body: { ids: ['a'] } }])
  const bad = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch
  await expect(fetchExpoReceipts(['a'], bad)).rejects.toThrow('503')
})

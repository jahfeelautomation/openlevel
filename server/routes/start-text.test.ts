import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { setPhoneFeature } from '../lib/phone-settings'
import { openTestShop } from '../notifications/test-shop'
import { conversationsRoute } from './conversations'

beforeEach(() => {
  vi.stubEnv('SHOP_TWILIO_ACCOUNT_SID', 'AC_test')
  vi.stubEnv('SHOP_TWILIO_AUTH_TOKEN', 'test')
})
afterEach(() => vi.unstubAllEnvs())

async function shop({ texting = true, number = '+16025550199' as string | null } = {}) {
  const { db } = await openTestShop()
  await db.query("UPDATE locations SET settings = $1 WHERE id = 'shop'", [
    JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: number } }),
  ])
  if (texting) await setPhoneFeature(db, 'shop', 'texting', true, 'zoe')
  await db.query(
    `INSERT INTO contacts (id, location_id, name, phones) VALUES
       ('dana','shop','Dana','{+16025550100}'), ('nophone','shop','No Phone','{}'), ('far','other','Far','{+16025550111}')`,
  )
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', conversationsRoute({ db }))
  const start = async (contactId: string) => {
    const res = await app.request('/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contactId }),
    })
    return { status: res.status, body: (await res.json()) as { conversation?: { id: string }; error?: string } }
  }
  const count = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM conversations'))[0]!.n
  return { db, start, count }
}

test('texting someone new opens the same thread their reply would land in', async () => {
  const { db, start } = await shop()
  const { status, body } = await start('dana')
  expect(status).toBe(200)
  const [row] = await db.query('SELECT contact_id, channel, provider, external_id FROM conversations WHERE id = $1', [
    body.conversation!.id,
  ])
  expect(row).toEqual({
    contact_id: 'dana',
    channel: 'sms',
    provider: 'twilio',
    external_id: '+16025550100|+16025550199',
  })
})

test('a contact who already has a text thread gets that one, even with texting off', async () => {
  const { db, start, count } = await shop({ texting: false })
  await db.query(
    `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id)
     VALUES ('old','shop','dana','sms','chatwoot','77')`,
  )
  expect((await start('dana')).body.conversation!.id).toBe('old')
  expect(await count()).toBe(1)
})

test.each([
  ['texting is off', { texting: false }, 'dana', 409],
  ['the business has no number', { number: null }, 'dana', 409],
  ['the contact has no phone', {}, 'nophone', 422],
  ['the contact is in another business', {}, 'far', 404],
] as const)('nothing is opened when %s', async (_why, setup, contactId, status) => {
  const { start, count } = await shop(setup)
  const answer = await start(contactId)
  expect(answer.status).toBe(status)
  expect(answer.body.error).toBeTruthy()
  expect(await count()).toBe(0)
})

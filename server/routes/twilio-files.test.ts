import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { callsRoute } from './calls'
import { conversationsRoute } from './conversations'

const PHOTO = 'https://api.twilio.com/2010-04-01/Accounts/AC_test/Messages/MM1/Media/ME1'
const VOICEMAIL = 'https://api.twilio.com/2010-04-01/Accounts/AC_test/Recordings/RE1'

beforeEach(() => {
  vi.stubEnv('SHOP_TWILIO_ACCOUNT_SID', 'AC_test')
  vi.stubEnv('SHOP_TWILIO_AUTH_TOKEN', 'test')
})
afterEach(() => vi.unstubAllEnvs())

async function shop(answer: () => Response, { url = PHOTO } = {}) {
  const { db } = await openTestShop()
  await db.query("UPDATE locations SET settings = $1 WHERE id = 'shop'", [
    JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: '+16025550199' } }),
  ])
  for (const loc of ['shop', 'other']) {
    await db.query(
      `INSERT INTO conversations (id, location_id, channel, provider, external_id) VALUES ($1,$2,'sms','twilio',$1)`,
      [`${loc}-chat`, loc],
    )
    await db.query(
      `INSERT INTO messages (id, location_id, conversation_id, direction, channel, provider, external_id, body, author_type, attachments)
       VALUES ($1,$2,$3,'inbound','sms','twilio',$1,'','contact',$4)`,
      [`${loc}-photo`, loc, `${loc}-chat`, JSON.stringify([{ url, contentType: 'image/jpeg' }])],
    )
    await db.query(
      `INSERT INTO calls (id, location_id, direction, status, provider, external_id, recording_url)
       VALUES ($1,$2,'inbound','voicemail','twilio',$1,$3)`,
      [`${loc}-call`, loc, VOICEMAIL],
    )
  }
  const asked: { url: string; auth: string | null }[] = []
  const fetchFile = (async (input: string, init?: RequestInit) => {
    asked.push({ url: input, auth: new Headers(init?.headers).get('authorization') })
    return answer()
  }) as unknown as typeof fetch
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/conversations', conversationsRoute({ db, fetchFile }))
  app.route('/calls', callsRoute({ db, fetchFile }))
  return { app, asked }
}
const file = (type: string) => () => new Response('bytes', { headers: { 'content-type': type } })

test('a texted photo is fetched with the business own Twilio account and passed on', async () => {
  const { app, asked } = await shop(file('image/jpeg'))
  const res = await app.request('/conversations/shop-chat/messages/shop-photo/files/0')
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('bytes')
  expect(res.headers.get('content-type')).toBe('image/jpeg')
  expect(res.headers.get('cache-control')).toContain('private')
  expect(asked).toEqual([{ url: PHOTO, auth: `Basic ${btoa('AC_test:test')}` }])
})

test('a voicemail comes back as an mp3', async () => {
  const { app, asked } = await shop(file('audio/mpeg'))
  const res = await app.request('/calls/shop-call/recording')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('audio/mpeg')
  expect(asked[0]!.url).toBe(`${VOICEMAIL}.mp3`)
})

test.each([
  '/conversations/other-chat/messages/other-photo/files/0',
  '/conversations/shop-chat/messages/other-photo/files/0',
  '/conversations/shop-chat/messages/shop-photo/files/1',
  '/conversations/shop-chat/messages/shop-photo/files/x',
  '/calls/other-call/recording',
])('%s is not found, and Twilio is never asked', async (path) => {
  const { app, asked } = await shop(file('image/jpeg'))
  const res = await app.request(path)
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual({ error: 'File not found.' })
  expect(asked).toEqual([])
})

test.each([
  'https://evil.example/x.jpg',
  'http://api.twilio.com/x',
  'https://api.twilio.com.evil.example/x',
  'https://a@evil.example/.twilio.com/',
])('the Twilio login never goes to %s', async (url) => {
  const { app, asked } = await shop(file('image/jpeg'), { url })
  const res = await app.request('/conversations/shop-chat/messages/shop-photo/files/0')
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual({ error: 'File not found.' })
  expect(asked).toEqual([])
})

test.each(['text/html', 'image/svg+xml'])('a %s file downloads and never opens as a page', async (type) => {
  const { app } = await shop(file(type))
  const res = await app.request('/conversations/shop-chat/messages/shop-photo/files/0')
  expect(res.headers.get('content-type')).toBe('application/octet-stream')
  expect(res.headers.get('content-disposition')).toBe('attachment')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
})

test('a file Twilio no longer has says so plainly', async () => {
  const { app } = await shop(() => new Response('secret detail', { status: 404 }))
  const res = await app.request('/calls/shop-call/recording')
  expect(res.status).toBe(502)
  expect(await res.json()).toEqual({ error: 'Twilio could not give us this file. It may have been deleted there.' })
})

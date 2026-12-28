import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { conversationsRoute } from './conversations'
import { publicFilesRoute } from './public-files'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0, 255])

beforeEach(() => {
  vi.stubEnv('SHOP_TWILIO_ACCOUNT_SID', 'AC_test')
  vi.stubEnv('SHOP_TWILIO_AUTH_TOKEN', 'test')
  vi.stubEnv('PUBLIC_APP_URL', 'https://crm.example.com/')
})
afterEach(() => vi.unstubAllEnvs())

async function shop() {
  const { db } = await openTestShop()
  await db.query('UPDATE locations SET settings = $1', [
    JSON.stringify({
      sending: { smsProvider: 'twilio', smsFrom: '+16025550199' },
      phone: { texting: { on: true } },
    }),
  ])
  await db.query("INSERT INTO contacts (id, location_id, name, phones) VALUES ('ann','shop','Ann','{+16025550111}')")
  const chat = (id: string, loc: string, provider: string, contact: string | null, phone: string) =>
    db.query(
      `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id)
       VALUES ($1,$2,$3,'sms',$4,$5)`,
      [id, loc, contact, provider, `${phone}|+16025550199`],
    )
  await chat('texts', 'shop', 'twilio', 'ann', '+16025550111')
  await chat('chatwoot', 'shop', 'chatwoot', null, '+16025550112')
  await db.query(
    "INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('link','shop','chatwoot','1',$1)",
    [JSON.stringify({ baseUrl: 'https://chat.example.com', accountId: '1', tokenSecretName: 'CHAT' })],
  )
  await chat('elsewhere', 'other', 'twilio', null, '+16025550113')

  const sent: URLSearchParams[] = []
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    sent.push(new URLSearchParams(String(init?.body)))
    return Response.json({ sid: `SM${sent.length}` }, { status: 201 })
  }) as unknown as typeof fetch
  const signedIn = (loc: string) => {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('operatorId', 'zoe')
      c.set('locationId', loc)
      await next()
    })
    app.route('/conversations', conversationsRoute({ db, fetchImpl, resolveSecret: () => 'test' }))
    return app
  }
  const app = signedIn('shop')
  const open = new Hono().route('/api/public/files', publicFilesRoute({ db }))
  const upload = (chatId = 'texts', body: Uint8Array = JPEG, on = app) =>
    on.request(`/conversations/${chatId}/files`, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: body as unknown as BodyInit,
    })
  const fileId = async (chatId?: string, on = app) =>
    ((await (await upload(chatId, JPEG, on)).json()) as { file: { id: string } }).file.id
  const send = (body: object, chatId = 'texts') =>
    app.request(`/conversations/${chatId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const saved = async () => (await db.query<{ id: string }>('SELECT id FROM messages')).length
  return { db, app, open, sent, upload, fileId, send, saved, other: signedIn('other') }
}

test('a photo goes to Twilio as a link that serves the same picture', async () => {
  const { open, sent, fileId, send } = await shop()
  const res = await send({ body: 'Here is the finished roof', files: [await fileId()] })
  expect(res.status).toBe(200)
  expect(sent[0]!.get('Body')).toBe('Here is the finished roof')
  const link = new URL(sent[0]!.get('MediaUrl')!)
  expect(link.origin).toBe('https://crm.example.com')

  const picture = await open.request(link.pathname)
  expect(picture.status).toBe(200)
  expect(new Uint8Array(await picture.arrayBuffer())).toEqual(JPEG)
  expect(picture.headers.get('content-type')).toBe('image/jpeg')
  expect(picture.headers.get('x-content-type-options')).toBe('nosniff')
})

test('the link stops working after a day, and staff can still see the photo', async () => {
  const { db, app, open, sent, fileId, send } = await shop()
  const { message } = (await (await send({ body: '', files: [await fileId()] })).json()) as { message: { id: string } }
  const link = new URL(sent[0]!.get('MediaUrl')!).pathname
  await db.query("UPDATE message_files SET created_at = now() - interval '25 hours'")
  expect((await open.request(link)).status).toBe(404)

  const seen = await app.request(`/conversations/texts/messages/${message.id}/files/0`)
  expect(seen.status).toBe(200)
  expect(new Uint8Array(await seen.arrayBuffer())).toEqual(JPEG)
  expect(seen.headers.get('cache-control')).toContain('private')
})

test('the public link is never shown to the app', async () => {
  const { app, sent, fileId, send } = await shop()
  await send({ body: 'Hi', files: [await fileId()] })
  const token = new URL(sent[0]!.get('MediaUrl')!).pathname.split('/').pop()!
  expect(await (await app.request('/conversations/texts')).text()).not.toContain(token)
})

test('a made-up link finds nothing', async () => {
  const { open } = await shop()
  expect((await open.request('/api/public/files/nope')).status).toBe(404)
})

test('a file from another business is refused and nothing is saved', async () => {
  const { other, sent, fileId, send, saved } = await shop()
  const theirs = await fileId('elsewhere', other)
  const res = await send({ body: 'Hi', files: [theirs] })
  expect(res.status).toBe(400)
  expect([sent.length, await saved()]).toEqual([0, 0])
})

test('only real pictures up to 5 MB are taken', async () => {
  const { upload } = await shop()
  expect((await upload('texts', new TextEncoder().encode('<script>alert(1)</script>'))).status).toBe(415)
  const big = new Uint8Array(5 * 1024 * 1024 + 1)
  big.set(JPEG)
  expect((await upload('texts', big)).status).toBe(413)
})

test('a picture can only be added to a text conversation of this business', async () => {
  const { upload } = await shop()
  expect((await upload('elsewhere')).status).toBe(404)
  expect((await upload('chatwoot')).status).toBe(400)
})

test('a photo cannot be sent on a channel that is not texting', async () => {
  const { fileId, send, saved } = await shop()
  const res = await send({ body: 'Hi', files: [await fileId()] }, 'chatwoot')
  expect(res.status).toBe(400)
  expect(await res.json()).toMatchObject({ error: 'Photos can only be sent by text.' })
  expect(await saved()).toBe(0)
})

test('no photo after STOP', async () => {
  const { db, sent, fileId, send, saved } = await shop()
  const id = await fileId()
  await db.query(
    "INSERT INTO opt_outs (location_id, channel, address, source) VALUES ('shop','sms','+16025550111','keyword')",
  )
  expect((await send({ body: '', files: [id] })).status).toBe(409)
  expect([sent.length, await saved()]).toEqual([0, 0])
})

test('a repeat sends once, and the same key with another photo is refused', async () => {
  const { sent, fileId, send } = await shop()
  const [one, two] = [await fileId(), await fileId()]
  const first = { body: 'Hi', files: [one], sendKey: 'key-12345' }
  expect((await send(first)).status).toBe(200)
  expect((await send(first)).status).toBe(200)
  expect((await send({ ...first, files: [two] })).status).toBe(409)
  expect(sent).toHaveLength(1)
})

test('without a public address the photo is refused before anything is saved', async () => {
  const { sent, fileId, send, saved } = await shop()
  const id = await fileId()
  vi.stubEnv('PUBLIC_APP_URL', '')
  expect((await send({ body: 'Hi', files: [id] })).status).toBe(400)
  expect([sent.length, await saved()]).toEqual([0, 0])
})

test('an empty message still needs a photo', async () => {
  const { send } = await shop()
  expect((await send({ body: '' })).status).toBe(400)
  expect((await send({ body: '', files: [] })).status).toBe(400)
})

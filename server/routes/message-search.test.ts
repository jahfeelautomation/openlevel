import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo } from '../repos/contacts-repo'
import { conversationsRoute } from './conversations'

async function open() {
  const { db } = await openTestShop()
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', conversationsRoute({ db }))
  const search = async (text: unknown) => {
    const res = await app.request('/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
    // biome-ignore lint/suspicious/noExplicitAny: test reads many reply shapes
    return { status: res.status, body: (await res.json()) as any }
  }
  const chat = async (id: string, contactId: string | null, loc = 'shop', status = 'open') => {
    await db.query(
      `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status) VALUES ($1,$2,$3,'sms','twilio',$1,$4)`,
      [id, loc, contactId, status],
    )
  }
  const say = async (id: string, conversationId: string, body: string | null, day: number, direction = 'inbound', loc = 'shop') => {
    await db.query(
      `INSERT INTO messages (id, location_id, conversation_id, direction, provider, external_id, body, created_at) VALUES ($1,$2,$3,$4,'twilio',$1,$5,$6)`,
      [id, loc, conversationId, direction, body, `2026-12-${String(day).padStart(2, '0')}T12:00:00Z`],
    )
  }
  const ann = (await new ContactsRepo(db, 'shop').upsertByMatch({ name: 'Ann Lee', phone: '+16785550101' }, 'manual')).id
  const bo = (await new ContactsRepo(db, 'shop').upsertByMatch({ name: 'Bo Diaz', phone: '+16785550102' }, 'manual')).id
  await chat('c-ann', ann)
  await chat('c-bo', bo, 'shop', 'closed')
  return { db, search, chat, say, ann, bo }
}

describe('POST /search: find words inside messages', () => {
  it('finds an older message, whatever the capitals, and says whose it is and when', async () => {
    const { search, say, ann } = await open()
    await say('m1', 'c-ann', 'The gate code is 4471', 1)
    await say('m2', 'c-ann', 'Thanks, see you then', 5)
    const { status, body } = await search('GATE code')
    expect(status).toBe(200)
    expect(body.found).toEqual([
      {
        conversation_id: 'c-ann',
        contact_id: ann,
        contact_name: 'Ann Lee',
        channel: 'sms',
        message_id: 'm1',
        body: 'The gate code is 4471',
        direction: 'inbound',
        created_at: expect.anything(),
      },
    ])
  })

  it('shows each conversation once with its newest match, newest first, closed ones too', async () => {
    const { search, say } = await open()
    await say('m1', 'c-ann', 'roof leak', 1)
    await say('m2', 'c-ann', 'the roof again', 3, 'outbound')
    await say('m3', 'c-bo', 'new roof please', 9)
    const { body } = await search('roof')
    expect(body.found.map((f: { message_id: string }) => f.message_id)).toEqual(['m3', 'm2'])
  })

  it('treats % and _ as plain characters', async () => {
    const { search, say } = await open()
    await say('m1', 'c-ann', 'I want 50% off', 1)
    await say('m2', 'c-bo', 'I want 500 bricks', 2)
    expect((await search('50%')).body.found.map((f: { message_id: string }) => f.message_id)).toEqual(['m1'])
    expect((await search('__')).body.found).toEqual([])
  })

  it('never finds another business’s messages', async () => {
    const { search, chat, say } = await open()
    await chat('c-far', null, 'other')
    await say('m1', 'c-far', 'secret gate code', 1, 'inbound', 'other')
    expect((await search('gate')).body.found).toEqual([])
  })

  it('needs at least two letters', async () => {
    const { search } = await open()
    expect((await search(' a ')).status).toBe(400)
  })
})

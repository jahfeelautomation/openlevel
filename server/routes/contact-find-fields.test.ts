import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import type { CreateMessageInput } from '../lib/anthropic'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'

// A contact's empty fields, looked up in what was said and noted before (workflows/find-fields/CONTEXT.md).

const SECRET = 'test-session'
beforeEach(() => vi.stubEnv('SHOP_ANTHROPIC_API_KEY', 'stub'))
afterEach(() => vi.unstubAllEnvs())

async function setup(answer: unknown[] | Error) {
  const { db } = await openTestShop()
  await db.query(`INSERT INTO custom_fields (id, location_id, key, label, type, options, position) VALUES
    ('f1','shop','roof_type','Roof type','dropdown','["Metal","Shingle"]',0), ('f2','shop','roof_size','Roof size','number','[]',1), ('f3','shop','gate','Gate code','text','[]',2)`)
  await db.query(`INSERT INTO contacts (id, location_id, name, custom_fields) VALUES ('sam','shop','Sam','{"gate":"1177"}'), ('new','shop','New','{}'), ('out','other','Out','{}')`)
  await db.query(`INSERT INTO conversations (id, location_id, contact_id, channel) VALUES ('v1','shop','sam','sms')`)
  await db.query(`INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, body, status, created_at) VALUES
    ('m1','shop','v1','sam','inbound','sms','We have a metal roof','received','2026-12-01T12:00:00Z'), ('m2','shop','v1','sam','outbound','sms','Shingle costs less','sent','2026-12-01T12:05:00Z')`)
  await db.query(`INSERT INTO calls (id, location_id, contact_id, direction, status, provider, transcript, created_at) VALUES
    ('k1','shop','sam','inbound','completed','twilio',E'Business: Is it 9000 feet?\\nCustomer: No, 2400 feet','2026-12-02T12:00:00Z')`)
  await db.query(`INSERT INTO contact_notes (id, location_id, contact_id, body, created_at) VALUES ('n1','shop','sam','Measured it: 2450 feet','2026-12-03T12:00:00Z')`)
  const claude = {
    createMessage: vi.fn(async (_: CreateMessageInput) => {
      if (answer instanceof Error) throw answer
      return { stopReason: 'tool_use', content: [{ type: 'tool_use' as const, id: 'u', name: 'fill_fields', input: { fields: answer } }] }
    }),
  }
  const app = createApp({ db, claude, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
  const find = async (contact = 'sam') => {
    const res = await app.request(`/api/loc/shop/contacts/${contact}/find-fields`, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: 'zoe' }, SECRET)}` } })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const put = async (key: string, value: unknown) =>
    (await app.request(`/api/loc/shop/contacts/sam/custom-fields/${key}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: 'zoe' }, SECRET)}` },
      body: JSON.stringify({ value }),
    })).status
  const saved = async () => (await db.query<any>("SELECT custom_fields FROM contacts WHERE id = 'sam'"))[0].custom_fields
  return { db, claude, find, put, saved }
}

describe('looking up empty fields', () => {
  test('gives each value with the words and the day it came from, and saves nothing', async () => {
    const t = await setup([{ key: 'roof_size', value: '2450', quote: 'Measured it: 2450 feet' }, { key: 'roof_type', value: 'metal', quote: 'We have a metal roof' }])
    expect(await t.find()).toEqual({ status: 200, json: { fields: [
      { key: 'roof_type', label: 'Roof type', type: 'dropdown', options: ['Metal', 'Shingle'], value: 'Metal', quote: 'We have a metal roof', source: 'Text', at: '2026-12-01T12:00:00.000Z' },
      { key: 'roof_size', label: 'Roof size', type: 'number', options: [], value: 2450, quote: 'Measured it: 2450 feet', source: 'Note', at: '2026-12-03T12:00:00.000Z' },
    ] } })
    expect((await t.db.query<any>("SELECT custom_fields FROM contacts WHERE id = 'sam'"))[0].custom_fields).toEqual({ gate: '1177' })
  })

  test('drops what only the business said, on a text or on a call', async () => {
    const t = await setup([{ key: 'roof_type', value: 'Shingle', quote: 'Shingle costs less' }, { key: 'roof_size', value: '9000', quote: 'Is it 9000 feet' }])
    expect((await t.find()).json).toEqual({ fields: [] })
  })

  test('asks only about empty fields, and never shows the AI what the others hold', async () => {
    const t = await setup([{ key: 'gate', value: '1', quote: 'We have a metal roof' }])
    expect((await t.find()).json).toEqual({ fields: [] })
    const asked = JSON.stringify(t.claude.createMessage.mock.calls[0]![0])
    expect(asked).toContain('Roof type')
    expect(asked).not.toContain('Gate code')
    expect(asked).not.toContain('1177')
  })

  test('asks the AI nothing when no field is empty or nothing was ever said', async () => {
    const t = await setup([])
    expect(await t.find('new')).toEqual({ status: 400, json: { error: 'There are no messages, calls or notes to read yet.' } })
    await t.db.query(`UPDATE contacts SET custom_fields = '{"gate":"1","roof_type":"Metal","roof_size":0}' WHERE id = 'sam'`)
    expect(await t.find()).toEqual({ status: 400, json: { error: 'Every field is already filled in.' } })
    expect(t.claude.createMessage).not.toHaveBeenCalled()
  })

  test('says so when the AI is not set up or does not answer, and never reaches another business', async () => {
    const t = await setup(new Error('down'))
    expect((await t.find()).status).toBe(502)
    expect((await t.find('out')).status).toBe(404)
    vi.stubEnv('SHOP_ANTHROPIC_API_KEY', '')
    expect((await t.find()).json).toEqual({ error: 'The AI is not set up for this business yet.' })
  })
})

describe('typing a value in', () => {
  test('a number with a comma is that number, and an empty box clears the field', async () => {
    const t = await setup([])
    expect(await t.put('roof_size', '2,400')).toBe(200)
    expect(await t.saved()).toEqual({ gate: '1177', roof_size: 2400 })
    expect(await t.put('roof_size', null)).toBe(200)
    expect(await t.put('gate', ' ')).toBe(200)
    expect(await t.saved()).toEqual({})
  })

  test.each([['roof_size', 'big'], ['roof_type', 'Tile'], ['wanted_by', '3/1/2027']])('a value that does not fit %s is refused and what is there stays', async (key, value) => {
    const t = await setup([])
    await t.db.query(`INSERT INTO custom_fields (id, location_id, key, label, type, position) VALUES ('f4','shop','wanted_by','Wanted by','date',3)`)
    await t.db.query(`UPDATE contacts SET custom_fields = '{"roof_size":5,"roof_type":"Metal","wanted_by":"2027-01-01"}' WHERE id = 'sam'`)
    expect(await t.put(key, value)).toBe(400)
    expect(await t.saved()).toEqual({ roof_size: 5, roof_type: 'Metal', wanted_by: '2027-01-01' })
  })
})

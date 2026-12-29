import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import { suggestFollowUp } from '../jobs/call-follow-up'
import type { CreateMessageInput } from '../lib/anthropic'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'

// The business's own fields, filled in from what the customer said once a person approves (workflows/call-follow-up/CONTEXT.md).

const SECRET = 'test-session'
const WORDS = 'Customer: The roof is metal and about 2,400 square feet.\nBusiness: Is it a tile roof?\nCustomer: No. We want it done by 2027-03-01, and yes, we have a dog.'
const METAL = { key: 'roof_type', value: 'metal', quote: 'The roof is metal' }

beforeEach(() => vi.stubEnv('SHOP_ANTHROPIC_API_KEY', 'stub'))
afterEach(() => vi.unstubAllEnvs())

async function setup(fields: unknown, rest: Record<string, unknown> = {}) {
  const { db } = await openTestShop()
  await db.query(`INSERT INTO custom_fields (id, location_id, key, label, type, options, position) VALUES
    ('f1','shop','roof_type','Roof type','dropdown','["Metal","Shingle"]',0), ('f2','shop','roof_size','Roof size','number','[]',1),
    ('f3','shop','wanted_by','Wanted by','date','[]',2), ('f4','shop','has_dog','Dog on site','checkbox','[]',3),
    ('f5','shop','gate','Gate code','text','[]',4), ('f6','other','secret','Other shop field','text','[]',0)`)
  await db.query(`INSERT INTO contacts (id, location_id, name, custom_fields) VALUES ('sam','shop','Sam Smith','{"gate":"1177"}')`)
  await db.query(`INSERT INTO calls (id, location_id, contact_id, direction, status, provider, transcript, created_at) VALUES ('k1','shop','sam','inbound','completed','twilio',$1,'2027-01-04T17:00:00Z')`, [WORDS])
  const claude = {
    createMessage: vi.fn(async (_: CreateMessageInput) => ({
      stopReason: 'tool_use',
      content: [{ type: 'tool_use' as const, id: 'u', name: 'suggest_follow_up', input: { note: '', next_step: '', due_on: '', quote: '', fields, ...rest } }],
    })),
  }
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/loc/shop/follow-ups${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${createSession({ operatorId: 'zoe' }, SECRET)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const waiting = async () => (await api('GET', '/waiting')).json.followUps as any[]
  const saved = async () => (await db.query<any>("SELECT custom_fields FROM contacts WHERE id = 'sam'"))[0].custom_fields
  await suggestFollowUp({ db, claude }, { locationId: 'shop', callId: 'k1' })
  return { db, claude, api, waiting, saved }
}

describe('suggesting what goes in a field', () => {
  test('a value the customer said waits with their words, even with no note, and the contact does not change', async () => {
    const t = await setup([METAL])
    expect((await t.waiting())[0].fields).toEqual([
      { key: 'roof_type', label: 'Roof type', type: 'dropdown', options: ['Metal', 'Shingle'], value: 'Metal', quote: 'The roof is metal', now: null },
    ])
    expect(await t.saved()).toEqual({ gate: '1177' })
  })

  test('each kind of field gets the right kind of value', async () => {
    const t = await setup([
      { key: 'roof_size', value: '2,400', quote: 'about 2,400 square feet' },
      { key: 'wanted_by', value: '2027-03-01', quote: 'done by 2027-03-01' },
      { key: 'has_dog', value: 'yes', quote: 'we have a dog' },
    ])
    expect((await t.waiting())[0].fields.map((f: any) => f.value)).toEqual([2400, '2027-03-01', true])
  })

  test.each([
    ['words the customer never said', { ...METAL, quote: 'It is a metal roof' }],
    ['words only the business said', { ...METAL, quote: 'Is it a tile roof?' }],
    ['no words at all', { ...METAL, quote: '' }],
    ['a choice the field does not have', { ...METAL, value: 'Tile' }],
    ['a number that is not one', { key: 'roof_size', value: 'big', quote: 'square feet' }],
    ['a day that does not exist', { key: 'wanted_by', value: '2027-02-30', quote: 'done by 2027-03-01' }],
    ['a field of another business', { key: 'secret', value: 'x', quote: 'The roof is metal' }],
    ['what the field already says', { key: 'gate', value: '1177', quote: 'The roof is metal' }],
    ['something that is not a field', 'metal'],
  ])('a value with %s is dropped', async (_, field) => {
    const t = await setup([field], { note: 'Wants a new roof.' })
    expect((await t.waiting())[0].fields).toEqual([])
  })

  test('the AI is told the fields of this business only, and never what they hold now', async () => {
    const t = await setup([])
    const asked = JSON.stringify(t.claude.createMessage.mock.calls[0]![0])
    expect(asked).toContain('Roof type')
    expect(asked).not.toContain('Other shop field')
    expect(asked).not.toContain('1177')
    expect(await t.waiting()).toEqual([])
  })

  test('a person sees what a changed value would replace', async () => {
    const t = await setup([{ key: 'gate', value: '9000', quote: 'we have a dog' }])
    expect((await t.waiting())[0].fields[0]).toMatchObject({ key: 'gate', value: '9000', now: '1177' })
  })
})

describe('deciding', () => {
  const NOTHING = { note: null, nextStep: null, dueAt: null }

  test('approving saves exactly the values the person kept, and leaves every other field alone', async () => {
    const t = await setup([METAL, { key: 'roof_size', value: '2400', quote: '2,400 square feet' }])
    const [one] = await t.waiting()
    expect((await t.api('POST', `/${one.id}/approve`, { ...NOTHING, fields: { roof_size: '2500' } })).status).toBe(200)
    expect(await t.saved()).toEqual({ gate: '1177', roof_size: 2500 })
    expect((await t.db.query<any>('SELECT approved_fields, decided_by FROM call_follow_ups'))[0]).toEqual({ approved_fields: { roof_size: 2500 }, decided_by: 'zoe' })
    expect((await t.api('POST', `/${one.id}/approve`, { ...NOTHING, fields: { roof_type: 'Metal' } })).status).toBe(409)
    expect(await t.saved()).toEqual({ gate: '1177', roof_size: 2500 })
  })

  test.each([
    ['a field that was not suggested', { gate: '0000' }],
    ['a choice the field does not have', { roof_type: 'Tile' }],
    ['an empty value', { roof_type: '' }],
  ])('%s is refused, and the suggestion stays', async (_, fields) => {
    const t = await setup([METAL])
    const [one] = await t.waiting()
    expect((await t.api('POST', `/${one.id}/approve`, { ...NOTHING, note: 'x', fields })).status).toBe(400)
    expect(await t.saved()).toEqual({ gate: '1177' })
    expect(await t.waiting()).toHaveLength(1)
  })

  test('a field the business deleted while it waited is no longer offered', async () => {
    const t = await setup([METAL], { note: 'Wants a new roof.' })
    await t.db.query("DELETE FROM custom_fields WHERE id = 'f1'")
    expect((await t.waiting())[0].fields).toEqual([])
  })
})

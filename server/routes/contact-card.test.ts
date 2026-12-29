import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp } from '../index'
import type { CreateMessageInput } from '../lib/anthropic'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'

// A photo of a business card becomes a contact to check (workflows/card-scan/CONTEXT.md).
// Real SQL and routes; only the AI is a stand-in.

const SECRET = 'test-session'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

beforeEach(() => vi.stubEnv('SHOP_ANTHROPIC_API_KEY', 'stub'))
afterEach(() => vi.unstubAllEnvs())

async function setup(reads: Record<string, unknown> | Error | null = {}) {
  const { db } = await openTestShop()
  const claude = {
    createMessage: vi.fn(async (_: CreateMessageInput) => {
      if (reads instanceof Error) throw reads
      return { stopReason: 'tool_use', content: reads ? [{ type: 'tool_use' as const, id: 'u', name: 'read_card', input: reads }] : [] }
    }),
  }
  const app = createApp({ db, claude, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
  const send = async (path: string, body: BodyInit, type: string, who = 'zoe', loc = 'shop') => {
    const res = await app.request(`/api/loc/${loc}/contacts${path}`, {
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}`, 'content-type': type },
      body,
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  return {
    db, claude,
    scan: (photo: Uint8Array = JPEG, who?: string, loc?: string) => send('/card', photo as BodyInit, 'image/jpeg', who, loc),
    add: (contact: Record<string, string>) => send('', JSON.stringify(contact), 'application/json'),
    count: async (table: 'contacts' | 'contact_notes' | 'message_files') => (await db.query(`SELECT 1 FROM ${table}`)).length,
  }
}

const CARD = { name: 'Dana Cole', phone: '(404) 555-0190', email: 'Dana@ColeRoofing.test', other: ['Cole Roofing', 'Owner', 'coleroofing.test'] }

describe('reading a business card', () => {
  test('gives back the name, phone, email and the rest to check, and saves nothing', async () => {
    const t = await setup(CARD)
    const before = await t.count('contacts')
    expect(await t.scan()).toEqual({
      status: 200,
      json: { card: { name: 'Dana Cole', phone: '(404) 555-0190', email: 'dana@coleroofing.test', note: 'From their business card:\nCole Roofing\nOwner\ncoleroofing.test' } },
    })
    expect(await t.count('contacts')).toBe(before)
    expect(await t.count('contact_notes')).toBe(0)
    expect(await t.count('message_files')).toBe(0)
  })

  test('shows the AI the photo itself', async () => {
    const t = await setup(CARD)
    await t.scan()
    expect(t.claude.createMessage.mock.calls[0]![0].messages[0]!.content).toContainEqual({
      type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(JPEG).toString('base64') },
    })
  })

  test('leaves out a phone or email that is not a real one', async () => {
    const t = await setup({ ...CARD, phone: '555-01', email: 'dana at cole' })
    expect((await t.scan()).json.card).toMatchObject({ name: 'Dana Cole', phone: '', email: '' })
  })

  test('takes the extension off the number, so it can be called, and keeps it in the note', async () => {
    const t = await setup({ ...CARD, phone: '404-555-0190 ext. 204' })
    const { card } = (await t.scan()).json
    expect(card.phone).toBe('404-555-0190')
    expect(card.note).toContain('Extension 204')
  })

  test('uses the company as the name when no person is on the card', async () => {
    const t = await setup({ name: '', phone: '', email: '', company: 'Cole Roofing', other: [] })
    expect((await t.scan()).json.card).toEqual({ name: 'Cole Roofing', phone: '', email: '', note: '' })
  })

  test('says so when there is no card to read', async () => {
    const t = await setup({ name: ' ', phone: '', email: '', other: [] })
    expect(await t.scan()).toEqual({ status: 422, json: { error: 'No contact details could be read. Try again closer up, in good light.' } })
  })

  test('says so when the AI does not answer, is not set up, or gets something that is not a photo', async () => {
    expect((await (await setup(new Error('down'))).scan()).status).toBe(502)
    expect((await (await setup(null)).scan()).status).toBe(502)
    const odd = await setup(CARD)
    expect((await odd.scan(new Uint8Array([1, 2, 3, 4]))).status).toBe(415)
    expect((await odd.scan(new Uint8Array(4 * 1024 * 1024))).status).toBe(413)
    expect(odd.claude.createMessage).not.toHaveBeenCalled()
    vi.stubEnv('SHOP_ANTHROPIC_API_KEY', '')
    expect(await odd.scan()).toEqual({ status: 400, json: { error: 'The AI is not set up for this business yet.' } })
  })

  test('is only for people who can use this business', async () => {
    const t = await setup(CARD)
    expect((await t.scan(JPEG, 'out')).status).toBe(403)
    expect(t.claude.createMessage).not.toHaveBeenCalled()
  })
})

describe('saving a contact with a note', () => {
  test('saves both, with who wrote the note', async () => {
    const t = await setup()
    const { json } = await t.add({ name: 'Dana Cole', phone: '4045550190', note: 'From their business card:\nCole Roofing' })
    const notes = await t.db.query<{ contact_id: string; body: string; author: string }>('SELECT contact_id, body, author FROM contact_notes')
    expect(notes).toEqual([{ contact_id: json.contact.id, body: 'From their business card:\nCole Roofing', author: expect.stringMatching(/zoe/i) }])
  })

  test('puts the note on the person already there, and only once if saved again', async () => {
    const t = await setup()
    const card = { name: 'Dana Cole', phone: '4045550190', note: 'Cole Roofing' }
    const first = await t.add(card)
    const again = await t.add(card)
    expect(again.json).toMatchObject({ created: false, contact: { id: first.json.contact.id } })
    expect(await t.count('contact_notes')).toBe(1)
  })

  test('a note alone is not a contact, and an empty note is not saved', async () => {
    const t = await setup()
    expect((await t.add({ note: 'Cole Roofing' })).status).toBe(400)
    expect((await t.add({ name: 'Dana', note: '  ' })).status).toBe(201)
    expect(await t.count('contact_notes')).toBe(0)
  })
})

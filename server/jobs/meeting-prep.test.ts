import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CreateMessageInput } from '../lib/anthropic'
import { readRecap } from '../lib/contact-recap'
import { openTestShop } from '../notifications/test-shop'
import { prepareMeetings } from './meeting-prep'

// The recap is waiting on the appointment before the visit (workflows/meeting-prep/CONTEXT.md).
// Real SQL; only the AI is a stand-in. The visit is at 17:00.

const NOW = '2027-01-05T15:30:00Z'

beforeEach(() => vi.stubEnv('SHOP_ANTHROPIC_API_KEY', 'stub'))
afterEach(() => vi.unstubAllEnvs())

async function setup(visit: { startsAt?: string; status?: string; contact?: string | null } = {}) {
  const { db } = await openTestShop()
  await db.query("INSERT INTO contacts (id, location_id, name) VALUES ('sam','shop','Sam Smith')")
  await db.query("INSERT INTO contact_notes (id, location_id, contact_id, body, author) VALUES ('n1','shop','sam','Has a steep roof','Zoe')")
  await db.query("INSERT INTO calendars (id, location_id, name) VALUES ('prep-cal','shop','Estimates')")
  const start = visit.startsAt ?? '2027-01-05T17:00:00Z'
  await db.query(
    `INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, status)
     VALUES ('a1','shop','prep-cal',$1,'Estimate',$2,$2::timestamptz + interval '1 hour',$3)`,
    [visit.contact === undefined ? 'sam' : visit.contact, start, visit.status ?? 'scheduled'],
  )
  const claude = {
    createMessage: vi.fn(async (input: CreateMessageInput) => {
      const line = String(input.messages[0]!.content).split('\n').find((l) => l.includes('steep roof')) ?? ''
      const lines = [{ part: 'who', text: 'Their roof is steep.', sources: [Number(/^\[(\d+)\]/.exec(line)?.[1] ?? 0)] }]
      return { stopReason: 'tool_use', content: [{ type: 'tool_use' as const, id: 'u', name: 'write_recap', input: { lines } }] }
    }),
  }
  const run = (at = NOW) => prepareMeetings({ db, claude, now: () => new Date(at) })
  const lines = async () => (await readRecap(db, 'shop', 'sam'))?.recap?.lines.map((l) => l.text) ?? null
  return { db, claude, run, lines }
}

test('a visit in the next two hours has its recap waiting', async () => {
  const t = await setup()
  await t.run()
  expect(await t.lines()).toEqual(['Their roof is steep.'])
})

test('a visit further away waits its turn', async () => {
  const t = await setup()
  await t.run('2027-01-05T14:59:00Z')
  expect(t.claude.createMessage).not.toHaveBeenCalled()
  await t.run('2027-01-05T15:01:00Z')
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
})

test.each([
  ['already started', { startsAt: '2027-01-05T15:00:00Z' }],
  ['cancelled', { status: 'cancelled' }],
  ['done', { status: 'completed' }],
  ['with nobody linked', { contact: null }],
])('nothing is written for a visit that is %s', async (_, visit) => {
  const t = await setup(visit)
  await t.run()
  expect(t.claude.createMessage).not.toHaveBeenCalled()
})

test('one visit asks the AI once, even when it does not answer', async () => {
  const t = await setup()
  t.claude.createMessage.mockRejectedValue(new Error('busy'))
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  await t.run()
  await t.run()
  quiet.mockRestore()
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
})

test('a visit moved to a new time is prepared again, with what is new', async () => {
  const t = await setup()
  await t.run()
  await t.db.query("UPDATE appointments SET starts_at = '2027-01-06T17:00:00Z', ends_at = '2027-01-06T18:00:00Z' WHERE id = 'a1'")
  await t.run('2027-01-06T16:00:00Z')
  expect(t.claude.createMessage).toHaveBeenCalledTimes(2)
})

test('two visits with the same customer ask the AI once', async () => {
  const t = await setup()
  await t.db.query("INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at) VALUES ('a2','shop','prep-cal','sam','Second look','2027-01-05T17:15:00Z','2027-01-05T17:20:00Z')")
  await t.run()
  expect(t.claude.createMessage).toHaveBeenCalledTimes(1)
})

test('a business without AI set up gets no recap and no error', async () => {
  vi.stubEnv('SHOP_ANTHROPIC_API_KEY', '')
  const t = await setup()
  await t.run()
  expect(t.claude.createMessage).not.toHaveBeenCalled()
  expect(await t.lines()).toBeNull()
})

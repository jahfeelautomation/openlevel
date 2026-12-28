import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, expect, test, vi } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { type Alert, deliverAlert, sendWaiting } from './deliver'
import type { PushMessage, PushTicket } from './expo-push'
import { loadSettings, saveSettings } from './settings'

// One alert, to the right people, once (workflows/app-notifications/CONTEXT.md). Real SQL; only Expo is a stand-in.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const NOON = new Date('2026-12-28T17:00:00Z') // noon in New York

let db: PgliteDatabase
let sent: PushMessage[]
const push = vi.fn(async (messages: PushMessage[]): Promise<PushTicket[]> => {
  sent.push(...messages)
  return messages.map((_, i) => ({ status: 'ok', id: `ticket-${sent.length}-${i}` }))
})

beforeEach(async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
  sent = []
  push.mockClear()
  await db.query("INSERT INTO locations (id, name, slug) VALUES ('shop','Shop','shop'), ('other','Other','other')")
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('zoe','zoe@example.test','Zoe','owner','x'), ('al','al@example.test','Al','member','x'), ('out','out@example.test','Out','owner','x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('zoe','shop'), ('al','shop'), ('out','other')")
  await db.query(
    `INSERT INTO push_tokens (id, operator_id, token, platform) VALUES
       ('t1','zoe','Tok[zoe-phone]','ios'), ('t2','zoe','Tok[zoe-tablet]','android'), ('t3','al','Tok[al]','ios'), ('t4','out','Tok[out]','ios')`,
  )
})

const alert = (over: Partial<Alert> = {}): Alert => ({
  locationId: 'shop',
  kind: 'message',
  eventKey: 'message:m1',
  title: 'Dana Reed',
  body: 'Can you come Tuesday?',
  target: { screen: 'conversation', id: 'c1' },
  ...over,
})
const run = (over: Partial<Alert> = {}, now = NOON) => deliverAlert({ db, push, now: () => now }, alert(over))
const bell = () => db.query<{ operator_id: string; title: string }>('SELECT operator_id, title FROM notifications ORDER BY operator_id')
const buzzed = () => sent.map((m) => m.to).sort()
const settings = (who: string, value: object) =>
  db.query('INSERT INTO notification_settings (operator_id, settings) VALUES ($1,$2)', [who, JSON.stringify(value)])

test('everyone at the business gets it, on every phone they have, and nobody else does', async () => {
  await run()
  expect((await bell()).map((r) => r.operator_id)).toEqual(['al', 'zoe'])
  expect(buzzed()).toEqual(['Tok[al]', 'Tok[zoe-phone]', 'Tok[zoe-tablet]'])
})

test('the phone gets the words, the sound, the unread count and where to go', async () => {
  await run({ kind: 'missed_call', eventKey: 'call:1' })
  const m = sent.find((x) => x.to === 'Tok[al]')
  expect(m).toMatchObject({
    title: 'Dana Reed', body: 'Can you come Tuesday?', channelId: 'missed_call', badge: 1, priority: 'high',
    data: { screen: 'conversation', id: 'c1', locationId: 'shop', kind: 'missed_call' },
  })
  expect(m?.sound).toBeTruthy()
  expect(m?.data.notificationId).toBeTruthy()
})

test('an alert carries the buttons for its kind and stacks with others about the same thing', async () => {
  await run()
  expect(sent[0]).toMatchObject({ categoryId: 'message', threadId: 'conversation:c1' })
  sent.length = 0
  await run({ kind: 'review', eventKey: 'review:1', target: { screen: 'reviews' } })
  expect(sent[0]).toMatchObject({ threadId: 'shop:reviews' })
  expect(sent[0]).not.toHaveProperty('categoryId')
})

test('only the alerts that cannot wait may break through a phone set to Focus', async () => {
  await run({ kind: 'missed_call', eventKey: 'call:1' })
  expect(sent[0]).toMatchObject({ interruptionLevel: 'time-sensitive' })
  sent.length = 0
  await run({ kind: 'payment', eventKey: 'pay:1' })
  expect(sent[0]).toMatchObject({ interruptionLevel: 'active' })
})

test('the same event twice buzzes once', async () => {
  await run()
  await run()
  expect(await bell()).toHaveLength(2)
  expect(sent).toHaveLength(3)
})

test('when Expo is down, trying again sends the push without a second bell entry', async () => {
  push.mockRejectedValueOnce(new Error('Expo is down'))
  await expect(run()).rejects.toThrow('Expo is down')
  await run()
  expect(await bell()).toHaveLength(2)
  expect(buzzed()).toEqual(['Tok[al]', 'Tok[zoe-phone]', 'Tok[zoe-tablet]'])
})

test('people are not alerted about what they did themselves', async () => {
  await run({ actorId: 'zoe' })
  expect((await bell()).map((r) => r.operator_id)).toEqual(['al'])
})

test('an alert meant for one person goes only to that person', async () => {
  await run({ kind: 'task_assigned', eventKey: 'task:1', onlyTo: ['al'] })
  expect((await bell()).map((r) => r.operator_id)).toEqual(['al'])
})

test('an alert meant for someone without access to the business goes nowhere', async () => {
  await run({ onlyTo: ['out'] })
  expect(await bell()).toEqual([])
  expect(sent).toEqual([])
})

test('someone who picked "only mine" is skipped for work that is not theirs', async () => {
  await settings('al', { onlyMine: true })
  await run({ assigneeId: 'zoe' })
  await run({ eventKey: 'message:m2' })
  await run({ eventKey: 'message:m3', assigneeId: 'al' })
  expect((await bell()).filter((r) => r.operator_id === 'al')).toHaveLength(1)
})

test('push off for a type still shows in the bell', async () => {
  await settings('al', { kinds: { message: { push: false } } })
  await run()
  expect((await bell()).map((r) => r.operator_id)).toEqual(['al', 'zoe'])
  expect(buzzed()).not.toContain('Tok[al]')
})

test('a type turned off fully leaves nothing', async () => {
  await settings('al', { kinds: { message: { push: false, bell: false } } })
  await run()
  expect((await bell()).map((r) => r.operator_id)).toEqual(['zoe'])
})

test("quiet hours follow the person's own clock, including past midnight", async () => {
  await settings('al', { timezone: 'America/New_York', quiet: { from: '21:00', to: '07:00' } })
  await run({ eventKey: 'a' }, new Date('2026-12-28T04:30:00Z')) // 11:30 pm
  await run({ eventKey: 'b' }, new Date('2026-12-28T11:59:00Z')) // 6:59 am
  expect(buzzed()).not.toContain('Tok[al]')
  await run({ eventKey: 'c' }, new Date('2026-12-28T12:00:00Z')) // 7:00 am
  expect(buzzed().filter((t) => t === 'Tok[al]')).toHaveLength(1)
  expect((await bell()).filter((r) => r.operator_id === 'al')).toHaveLength(3)
})

test('a phone Expo says is gone is forgotten', async () => {
  push.mockImplementationOnce(async (messages) =>
    messages.map((m) => m.to === 'Tok[zoe-tablet]'
      ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }
      : { status: 'ok', id: `ok-${m.to}` }),
  )
  await run()
  const left = await db.query<{ token: string }>('SELECT token FROM push_tokens ORDER BY token')
  expect(left.map((r) => r.token)).toEqual(['Tok[al]', 'Tok[out]', 'Tok[zoe-phone]'])
})

test('a time in the words reads on each person’s own clock, on the phone and in the bell', async () => {
  await settings('al', { timezone: 'America/Los_Angeles' })
  await run({
    kind: 'booking', eventKey: 'booking:a1', body: 'Roof check · Wed, Dec 30, 1:30 PM',
    time: { at: '2026-12-30T18:30:00.000Z', timezone: 'America/New_York' },
  })
  expect(sent.find((m) => m.to === 'Tok[al]')!.body).toBe('Roof check · Wed, Dec 30, 10:30 AM')
  expect(sent.find((m) => m.to === 'Tok[zoe-phone]')!.body).toBe('Roof check · Wed, Dec 30, 1:30 PM')
  expect(await db.query('SELECT operator_id, body FROM notifications ORDER BY operator_id')).toEqual([
    { operator_id: 'al', body: 'Roof check · Wed, Dec 30, 10:30 AM' },
    { operator_id: 'zoe', body: 'Roof check · Wed, Dec 30, 1:30 PM' },
  ])
})

test('two workers sending the same alert at the same moment buzz each phone once', async () => {
  const alert = { locationId: 'shop', kind: 'message', eventKey: 'twice', title: 'Dana', target: { screen: 'conversation', id: 'v1' } } as const
  await db.query(
    `INSERT INTO notifications (id, operator_id, location_id, kind, event_key, title, push_state)
     VALUES ('n-twice', 'al', 'shop', 'message', 'twice', 'Dana', 'waiting')`)
  await Promise.all([sendWaiting({ db, push }, alert), sendWaiting({ db, push }, alert)])
  expect(sent.filter((m) => m.to === 'Tok[al]')).toHaveLength(1)
})

test('an alert that could not be handed over is still waiting, so the retry sends it', async () => {
  push.mockImplementationOnce(async () => { throw new Error('no connection') })
  await expect(run()).rejects.toThrow('no connection')
  expect(sent).toEqual([])
  await run()
  expect(sent.filter((m) => m.to === 'Tok[al]')).toHaveLength(1)
})

test('saving choices without a clock keeps the clock the phone gave', async () => {
  await settings('al', { timezone: 'America/Los_Angeles' })
  await saveSettings(db, 'al', { onlyMine: true })
  expect((await loadSettings(db, ['al'])).get('al')).toEqual({ timezone: 'America/Los_Angeles', onlyMine: true })
})

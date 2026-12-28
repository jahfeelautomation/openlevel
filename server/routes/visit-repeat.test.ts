import { beforeEach, expect, test } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { calendarsRoute } from './calendars'

// Repeating visits: the rules in workflows/appointments/CONTEXT.md.

interface Visit {
  id: string
  title: string
  starts_at: string
  ends_at: string
  status: string
  series_id: string | null
}
interface Reply {
  status: number
  data: { appointment: Visit; appointments: Visit[]; booked?: number; cancelled?: number; error?: string }
}
type Call = (method: string, path: string, body?: unknown) => Promise<Reply>

let db: Awaited<ReturnType<typeof openTestShop>>['db']
let started: string[]
let alerts: { kind: string; title: string; body: string }[]
let shop: Call
let other: Call

const as = (operatorId: string, locationId: string): Call => {
  const app = new Hono<AppEnv>()
  app.use('/c/*', async (c, next) => {
    c.set('operatorId', operatorId)
    c.set('locationId', locationId)
    await next()
  })
  app.route('/c', calendarsRoute({ db, dispatch: async (e) => void started.push(e.triggerType), notify: async (a) => void alerts.push(a) }))
  return async (method, path, body) => {
    const res = await app.request(`/c${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }
}

// 10:00 in New York on a Monday, a week before the clocks go forward.
const visit = { calendarId: 'k1', title: 'Lawn care', startsAt: '2030-03-04T15:00:00.000Z', endsAt: '2030-03-04T15:30:00.000Z' }
const book = (extra: object = {}, call = shop) => call('POST', '/appointments', { ...visit, ...extra })
const saved = () => db.query<Visit>("SELECT * FROM appointments WHERE location_id = 'shop' ORDER BY starts_at")
const starts = async () => (await saved()).map((v) => new Date(v.starts_at).toISOString())

beforeEach(async () => {
  db = (await openTestShop()).db
  started = []
  alerts = []
  await db.query("INSERT INTO calendars (id, location_id, name, timezone) VALUES ('k1','shop','Visits','America/New_York')")
  shop = as('zoe', 'shop')
  other = as('out', 'other')
})

test('a weekly visit keeps its clock time when the clocks change', async () => {
  const made = await book({ repeat: { every: 'week', times: 3 } })
  expect(made.status).toBe(201)
  expect(made.data.booked).toBe(3)
  expect(await starts()).toEqual(['2030-03-04T15:00:00.000Z', '2030-03-11T14:00:00.000Z', '2030-03-18T14:00:00.000Z'])
  expect((await saved()).map((v) => +new Date(v.ends_at) - +new Date(v.starts_at))).toEqual([1800000, 1800000, 1800000])
})

test('a visit can repeat every two weeks', async () => {
  await book({ repeat: { every: 'two_weeks', times: 2 } })
  expect(await starts()).toEqual(['2030-03-04T15:00:00.000Z', '2030-03-18T14:00:00.000Z'])
})

test('a monthly visit on the 31st uses the last day of shorter months', async () => {
  await book({ startsAt: '2030-01-31T15:00:00.000Z', endsAt: '2030-01-31T15:30:00.000Z', repeat: { every: 'month', times: 3 } })
  expect(await starts()).toEqual(['2030-01-31T15:00:00.000Z', '2030-02-28T15:00:00.000Z', '2030-03-31T14:00:00.000Z'])
})

test('the visits of a repeat belong together, and a single visit belongs to none', async () => {
  await book({ repeat: { every: 'week', times: 2 } })
  const ids = (await saved()).map((v) => v.series_id)
  expect(ids[0]).toBeTruthy()
  expect(ids[1]).toBe(ids[0])
  const single = await book({ startsAt: '2030-06-04T15:00:00.000Z', endsAt: '2030-06-04T15:30:00.000Z' })
  expect(single.data.appointment.series_id).toBeNull()
})

test('when one date is taken, none of them are booked and the date is named', async () => {
  await book({ title: 'Roof check', startsAt: '2030-03-11T14:15:00.000Z', endsAt: '2030-03-11T14:45:00.000Z' })
  const made = await book({ repeat: { every: 'week', times: 3 } })
  expect(made.status).toBe(409)
  expect(made.data.error).toContain('Roof check')
  expect(await saved()).toHaveLength(1)
})

test('a visit longer than the gap to the next one is refused', async () => {
  const made = await book({ endsAt: '2030-03-12T15:00:00.000Z', repeat: { every: 'week', times: 2 } })
  expect(made.status).toBe(400)
  expect(made.data.error).toBe('Each visit has to end before the next one starts. Nothing was booked.')
  expect(await saved()).toEqual([])
})

test('a repeat is between 2 and 52 visits', async () => {
  for (const times of [1, 53]) {
    expect((await book({ repeat: { every: 'week', times } })).status).toBe(400)
  }
  expect(await saved()).toEqual([])
})

test('booking a repeat starts the booking automations once', async () => {
  await book({ repeat: { every: 'week', times: 3 } })
  expect(started).toEqual(['appointment_booked'])
})

test('cancelling from one visit on leaves the earlier ones', async () => {
  await book({ repeat: { every: 'week', times: 4 } })
  const all = await saved()
  const gone = await shop('POST', `/appointments/${all[1]!.id}/cancel-rest`)
  expect(gone.status).toBe(200)
  expect(gone.data.cancelled).toBe(3)
  expect((await saved()).map((v) => v.status)).toEqual(['scheduled', 'cancelled', 'cancelled', 'cancelled'])
})

test('cancelling the rest leaves visits that are done', async () => {
  await book({ repeat: { every: 'week', times: 3 } })
  const all = await saved()
  await shop('PATCH', `/appointments/${all[1]!.id}`, { status: 'completed' })
  expect((await shop('POST', `/appointments/${all[0]!.id}/cancel-rest`)).data.cancelled).toBe(2)
  expect((await saved()).map((v) => v.status)).toEqual(['cancelled', 'completed', 'cancelled'])
})

test('a visit that does not repeat has no rest to cancel', async () => {
  const { id } = (await book()).data.appointment
  const gone = await shop('POST', `/appointments/${id}/cancel-rest`)
  expect(gone.status).toBe(409)
  expect(gone.data.error).toBe('This appointment does not repeat. Nothing was changed.')
  expect((await saved())[0]!.status).toBe('scheduled')
})

test('another business cannot cancel the rest', async () => {
  await book({ repeat: { every: 'week', times: 2 } })
  const gone = await other('POST', `/appointments/${(await saved())[0]!.id}/cancel-rest`)
  expect(gone.status).toBe(404)
  expect((await saved()).map((v) => v.status)).toEqual(['scheduled', 'scheduled'])
})

test('cancelling the rest sends one alert that counts the later visits', async () => {
  await book({ repeat: { every: 'week', times: 4 } })
  await shop('POST', `/appointments/${(await saved())[1]!.id}/cancel-rest`)
  expect(alerts.map((a) => a.kind)).toEqual(['booking_changed'])
  expect(alerts[0]!.title).toBe('Cancelled: Lawn care')
  expect(alerts[0]!.body).toMatch(/^Was .+ and 2 later visits$/)
})

test('the person picked for a repeat gets one alert, not one per visit', async () => {
  await book({ assigneeId: 'al', repeat: { every: 'week', times: 4 } })
  expect(alerts.map((a) => a.kind)).toEqual(['assigned'])
})

test('cancelling the rest leaves a visit someone has arrived at', async () => {
  await book({ repeat: { every: 'week', times: 3 } })
  const all = await saved()
  await db.query('UPDATE appointments SET arrived_at = now() WHERE id = $1', [all[1]!.id])
  await shop('POST', `/appointments/${all[0]!.id}/cancel-rest`)
  expect((await saved()).map((v) => v.status)).toEqual(['cancelled', 'scheduled', 'cancelled'])
})

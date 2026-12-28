import { beforeEach, expect, test } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { calendarsRoute } from './calendars'

// Who is doing a visit: the rules in workflows/appointments/CONTEXT.md.

interface Visit {
  id: string
  assignee: string | null
  assignee_name: string | null
}

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: { appointment: Visit; appointments: Visit[]; error?: string } }>

let db: Awaited<ReturnType<typeof openTestShop>>['db']
let shop: Call
let other: Call

const as = (operatorId: string, locationId: string): Call => {
  const app = new Hono<AppEnv>()
  app.use('/c/*', async (c, next) => {
    c.set('operatorId', operatorId)
    c.set('locationId', locationId)
    await next()
  })
  app.route('/c', calendarsRoute({ db }))
  return async (method, path, body) => {
    const res = await app.request(`/c${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }
}

const visit = { calendarId: 'k1', title: 'Roof check', startsAt: '2030-03-04T10:00:00.000Z', endsAt: '2030-03-04T10:30:00.000Z' }
const book = (extra: object = {}) => shop('POST', '/appointments', { ...visit, ...extra })
const give = (id: string, assigneeId: string | null, call = shop) => call('PUT', `/appointments/${id}/assignee`, { assigneeId })
const saved = async (id: string) => (await shop('GET', `/appointments/${id}`)).data.appointment

beforeEach(async () => {
  db = (await openTestShop()).db
  await db.query("INSERT INTO calendars (id, location_id, name) VALUES ('k1','shop','Visits')")
  shop = as('zoe', 'shop')
  other = as('out', 'other')
})

test('a visit is booked for one person on the team', async () => {
  const made = await book({ assigneeId: 'al' })
  expect(made.status).toBe(201)
  expect(await saved(made.data.appointment.id)).toMatchObject({ assignee: 'al', assignee_name: 'Al' })
})

test('a visit booked without a person has nobody on it', async () => {
  const made = await book()
  expect(await saved(made.data.appointment.id)).toMatchObject({ assignee: null, assignee_name: null })
})

test('a visit cannot be booked for someone who is not on the team', async () => {
  const made = await book({ assigneeId: 'out' })
  expect(made.status).toBe(400)
  expect(made.data.error).toBe("That person isn't on this team. Nothing was booked.")
  expect(await db.query("SELECT id FROM appointments WHERE location_id = 'shop'")).toEqual([])
})

test('a visit is given to someone, then to nobody', async () => {
  const { id } = (await book()).data.appointment
  const given = await give(id, 'al')
  expect(given.status).toBe(200)
  expect(given.data.appointment).toMatchObject({ assignee: 'al', assignee_name: 'Al' })
  expect((await give(id, null)).data.appointment).toMatchObject({ assignee: null, assignee_name: null })
})

test('giving a visit to someone outside the team changes nothing', async () => {
  const { id } = (await book({ assigneeId: 'al' })).data.appointment
  const refused = await give(id, 'out')
  expect(refused.status).toBe(400)
  expect(refused.data.error).toBe('Pick someone on this team.')
  expect((await saved(id)).assignee).toBe('al')
})

test('another business cannot give out this visit', async () => {
  const { id } = (await book({ assigneeId: 'al' })).data.appointment
  const refused = await give(id, 'out', other)
  expect(refused.status).toBe(404)
  expect(refused.data.error).toBe('This appointment was not found. Nothing was changed.')
  expect((await saved(id)).assignee).toBe('al')
})

test('the calendar list says who is doing each visit', async () => {
  await book({ assigneeId: 'al' })
  const list = await shop('GET', '/appointments?from=2030-03-04T00:00:00.000Z&to=2030-03-05T00:00:00.000Z')
  expect(list.data.appointments).toMatchObject([{ assignee: 'al', assignee_name: 'Al' }])
})

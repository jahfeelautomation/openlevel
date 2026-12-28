import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { CalendarsRepo } from '../repos/calendars-repo'
import { calendarsRoute } from './calendars'

// The check-in rules in workflows/appointments/CONTEXT.md: who arrived at a visit, when,
// where if they shared it, and when they left.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

interface Visit {
  id: string
  arrived_at: string | null
  arrived_by: string | null
  arrived_by_name: string | null
  arrived_lat: number | null
  arrived_lng: number | null
  left_at: string | null
}

async function open() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ('shop','Shop','shop'), ('other','Other','other')")
  await db.query(
    "INSERT INTO operators (id, email, name, password_hash) VALUES ('zoe','zoe@example.com','Zoe','x'), ('al','al@example.com','AL','x')",
  )
  const as = (operatorId: string, locationId: string) => {
    const app = new Hono<AppEnv>()
    app.use('/c/*', async (c, next) => {
      c.set('operatorId', operatorId)
      c.set('locationId', locationId)
      await next()
    })
    app.route('/c', calendarsRoute({ db }))
    return async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`/c${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = (await res.json()) as { appointment: Visit; appointments: Visit[]; error?: string }
      return { status: res.status, data }
    }
  }
  const zoe = as('zoe', 'shop')
  const calendar = await new CalendarsRepo(db, 'shop').create({ name: 'Visits', durationMin: 30 })
  const booked = await zoe('POST', '/appointments', {
    calendarId: calendar.id,
    title: 'Estimate',
    startsAt: '2030-03-04T10:00:00.000Z',
    endsAt: '2030-03-04T10:30:00.000Z',
  })
  expect(booked.status).toBe(201)
  const visit = `/appointments/${booked.data.appointment.id}`
  const now = async () => (await zoe('GET', visit)).data.appointment
  return { zoe, al: as('al', 'shop'), outsider: as('al', 'other'), visit, now }
}

describe('checking in at a visit', () => {
  it('saves who arrived, when and where', async () => {
    const { al, visit, now } = await open()
    const res = await al('POST', `${visit}/arrive`, { lat: 33.749, lng: -84.388 })
    expect(res.status).toBe(200)
    expect(res.data.appointment.arrived_at).toBeTruthy()
    expect(await now()).toMatchObject({
      arrived_by: 'al',
      arrived_by_name: 'AL',
      arrived_lat: 33.749,
      arrived_lng: -84.388,
      left_at: null,
    })
  })

  it('works without a place', async () => {
    const { al, visit, now } = await open()
    expect((await al('POST', `${visit}/arrive`, {})).status).toBe(200)
    expect(await now()).toMatchObject({ arrived_by: 'al', arrived_lat: null, arrived_lng: null })
  })

  it('keeps the first arrival when someone taps again', async () => {
    const { al, zoe, visit, now } = await open()
    await al('POST', `${visit}/arrive`, { lat: 33.749, lng: -84.388 })
    const first = await now()
    const again = await zoe('POST', `${visit}/arrive`, { lat: 1, lng: 2 })
    expect(again.status).toBe(200)
    expect(again.data.appointment.arrived_by_name).toBe('AL')
    expect(await now()).toEqual(first)
  })

  it('refuses half a place and a place that is not on the map', async () => {
    const { al, visit, now } = await open()
    for (const place of [{ lat: 33 }, { lng: -84 }, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }]) {
      const res = await al('POST', `${visit}/arrive`, place)
      expect(res.status).toBe(400)
      expect(res.data.error).toMatch(/Nothing was changed\.$/)
    }
    expect((await now()).arrived_at).toBeNull()
  })

  it('refuses a cancelled visit', async () => {
    const { al, visit, now } = await open()
    await al('PATCH', visit, { status: 'cancelled' })
    const res = await al('POST', `${visit}/arrive`, {})
    expect(res.status).toBe(409)
    expect(res.data.error).toBe('This appointment is cancelled, so you cannot check in. Nothing was changed.')
    expect((await now()).arrived_at).toBeNull()
  })

  it('does not find a visit of another business', async () => {
    const { outsider, visit, now } = await open()
    for (const [method, step] of [['POST', 'arrive'], ['POST', 'leave'], ['DELETE', 'arrive']] as const) {
      expect((await outsider(method, `${visit}/${step}`, {})).status).toBe(404)
    }
    expect((await now()).arrived_at).toBeNull()
  })

  it('saves when they left, once', async () => {
    const { al, visit, now } = await open()
    await al('POST', `${visit}/arrive`, {})
    expect((await al('POST', `${visit}/leave`)).status).toBe(200)
    const first = (await now()).left_at
    expect(first).toBeTruthy()
    await al('POST', `${visit}/leave`)
    expect((await now()).left_at).toEqual(first)
  })

  it('refuses to leave a visit nobody arrived at', async () => {
    const { al, visit, now } = await open()
    const res = await al('POST', `${visit}/leave`)
    expect(res.status).toBe(409)
    expect(res.data.error).toBe('Nobody has checked in at this appointment yet. Nothing was changed.')
    expect((await now()).left_at).toBeNull()
  })

  it('takes back a check-in made by mistake, place included', async () => {
    const { al, visit, now } = await open()
    await al('POST', `${visit}/arrive`, { lat: 33.749, lng: -84.388 })
    await al('POST', `${visit}/leave`)
    expect((await al('DELETE', `${visit}/arrive`)).status).toBe(200)
    expect(await now()).toMatchObject({
      arrived_at: null,
      arrived_by: null,
      arrived_lat: null,
      arrived_lng: null,
      left_at: null,
    })
  })

  it('shows the check-in in the list of appointments', async () => {
    const { al, zoe, visit } = await open()
    await al('POST', `${visit}/arrive`, {})
    const list = await zoe('GET', '/appointments?from=2030-03-04T00:00:00.000Z&to=2030-03-05T00:00:00.000Z')
    expect(list.data.appointments[0]).toMatchObject({ arrived_by: 'al', arrived_by_name: 'AL' })
  })
})

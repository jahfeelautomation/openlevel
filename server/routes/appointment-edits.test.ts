import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, describe, expect, test } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { buildAgentTools } from '../lib/agent-tools'
import { buildOperatorTools, confirmOperatorWrite } from '../lib/operator-tools'
import { AppointmentsRepo } from '../repos/appointments-repo'
import { calendarsRoute } from './calendars'
import { publicBookingRoute } from './public-booking'

// The real routes, AI tool sets and SQL (PGlite). PGlite runs one query at a
// time, so the "between the check and the save" tests prove the SQL conditions,
// not how two Postgres connections behave at the same moment.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const NOW = new Date('2030-01-01T00:00:00.000Z')
const at = (hhmm: string) => `2030-01-02T${hhmm}:00.000Z`

type Row = Record<string, any>

const open: PGlite[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup() {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const real = new PgliteDatabase(pg)
  // Runs once, just before the first query that matches. It stands in for
  // another booking landing between a check and a save.
  let before: { match: RegExp; run: () => Promise<unknown> } | null = null
  const db: Database = {
    async query<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (before?.match.test(sql)) {
        const { run } = before
        before = null
        await run()
      }
      return real.query<T>(sql, params)
    },
  }
  const everyDay = JSON.stringify([0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })))
  for (const loc of ['locA', 'locB']) {
    await real.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$1)', [loc])
    await real.query("INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Sample Person')", [
      `c-${loc}`,
      loc,
    ])
  }
  await real.query(
    `INSERT INTO calendars (id, location_id, name, duration_min, booking_enabled, booking_slug, timezone,
       slot_interval_min, buffer_min, notice_min, rolling_days, availability)
     VALUES ('calA','locA','Consults',30,true,'consult','UTC',15,0,0,60,$1)`,
    [everyDay],
  )
  await real.query("INSERT INTO calendars (id, location_id, name) VALUES ('calA2','locA','Inspections')")
  await real.query("INSERT INTO calendars (id, location_id, name) VALUES ('calB','locB','Other place')")

  function staff(loc = 'locA') {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('operatorId', 'op1')
      c.set('locationId', loc)
      await next()
    })
    app.route('/', calendarsRoute({ db }))
    return app
  }
  const publicApp = new Hono<AppEnv>()
  publicApp.route('/', publicBookingRoute({ db, now: () => NOW }))

  const call = async (app: Hono<AppEnv>, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Row }
  }

  /** Written straight to the database: sample data the routes would refuse now. */
  async function put(id: string, calendarId: string, startHm: string, endHm: string, opts: Row = {}) {
    await real.query(
      `INSERT INTO appointments (id, location_id, calendar_id, title, starts_at, ends_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, opts.loc ?? 'locA', calendarId, opts.title ?? `Appt ${id}`, at(startHm), at(endHm), opts.status ?? 'scheduled'],
    )
  }
  const row = async (id: string) =>
    (await real.query<Row>('SELECT id, status, starts_at, ends_at FROM appointments WHERE id=$1', [id]))[0]
  const count = async (calendarId = 'calA') =>
    (await real.query<Row>("SELECT count(*)::int AS n FROM appointments WHERE calendar_id=$1 AND status <> 'cancelled'", [calendarId]))[0]!.n as number
  const iso = (v: unknown) => new Date(v as string).toISOString()

  return {
    db,
    real,
    staff,
    publicApp,
    call,
    put,
    row,
    count,
    iso,
    beforeNext(match: RegExp, run: () => Promise<unknown>) {
      before = { match, run }
    },
  }
}

const book = (calendarId: string, startHm: string, endHm: string, title = 'New booking') => ({
  calendarId,
  title,
  startsAt: at(startHm),
  endsAt: at(endHm),
})

describe('rule 1: one live appointment at a time on a calendar', () => {
  test('a staff booking that overlaps another is refused and names it', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { title: 'Inspection: Oak Ave' })
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '10:30', '11:30'))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('This time overlaps "Inspection: Oak Ave" on the same calendar. Nothing was changed.')
    expect(res.body.conflict).toMatchObject({ id: 'a1', title: 'Inspection: Oak Ave' })
    expect(await t.count()).toBe(1)
  })

  test.each([
    ['starts inside it', '10:15', '10:45'],
    ['covers it', '09:30', '11:30'],
    ['starts at the same time', '10:00', '10:30'],
    ['ends inside it', '09:30', '10:01'],
  ])('a booking that %s is refused', async (_label, s, e) => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', s, e))
    expect(res.status).toBe(409)
    expect(await t.count()).toBe(1)
  })

  test.each([
    ['right after it', '11:00', '11:30'],
    ['right before it', '09:30', '10:00'],
  ])('a booking %s is allowed', async (_label, s, e) => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', s, e))
    expect(res.status).toBe(201)
    expect(await t.count()).toBe(2)
  })

  test('the same time on another calendar is allowed', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA2', '10:00', '11:00'))
    expect(res.status).toBe(201)
  })

  test('a cancelled appointment does not hold its time', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { status: 'cancelled' })
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '10:30', '11:30'))
    expect(res.status).toBe(201)
  })

  test.each(['confirmed', 'completed', 'no_show'])('a %s appointment still holds its time', async (status) => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { status })
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '10:30', '11:30'))
    expect(res.status).toBe(409)
  })

  test("another location's data never blocks or shows up here", async () => {
    const t = await setup()
    // Bad data: a row from locB pointing at locA's calendar.
    await t.put('x1', 'calA', '10:00', '11:00', { loc: 'locB', title: 'Private elsewhere' })
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '10:30', '11:30'))
    expect(res.status).toBe(201)
    expect(JSON.stringify(res.body)).not.toContain('Private elsewhere')
  })

  test('a booking that lands between the check and the save is still refused and named', async () => {
    const t = await setup()
    t.beforeNext(/INSERT INTO appointments/, () => t.put('late', 'calA', '10:15', '10:45', { title: 'Landed first' }))
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '10:00', '11:00'))
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('"Landed first"')
    expect(await t.count()).toBe(1)
  })
})

describe('rule 2: changing the time', () => {
  test('moving onto another appointment is refused, names it, and changes nothing', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { title: 'Morning visit' })
    await t.put('a2', 'calA', '12:00', '12:30')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', { startsAt: at('10:45'), endsAt: at('11:15') })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('This time overlaps "Morning visit" on the same calendar. Nothing was changed.')
    const a2 = await t.row('a2')
    expect(t.iso(a2!.starts_at)).toBe(at('12:00'))
    expect(t.iso(a2!.ends_at)).toBe(at('12:30'))
  })

  test('moving an appointment over its own old time is allowed', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', { startsAt: at('10:10'), endsAt: at('11:10') })
    expect(res.status).toBe(200)
    expect(t.iso((await t.row('a1'))!.starts_at)).toBe(at('10:10'))
  })

  test('moving right up against another appointment is allowed', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    await t.put('a2', 'calA', '12:00', '12:30')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', { startsAt: at('11:00'), endsAt: at('11:30') })
    expect(res.status).toBe(200)
  })

  test('a cancelled appointment can be moved anywhere, because it holds no time', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    await t.put('a2', 'calA', '12:00', '12:30', { status: 'cancelled' })
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', { startsAt: at('10:15'), endsAt: at('10:45') })
    expect(res.status).toBe(200)
    expect((await t.row('a2'))!.status).toBe('cancelled')
  })

  test('an appointment that lands between the check and the save still blocks the move', async () => {
    const t = await setup()
    await t.put('a2', 'calA', '12:00', '12:30')
    t.beforeNext(/UPDATE appointments/, () => t.put('late', 'calA', '10:00', '10:30', { title: 'Landed first' }))
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', { startsAt: at('10:15'), endsAt: at('10:45') })
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('"Landed first"')
    expect(t.iso((await t.row('a2'))!.starts_at)).toBe(at('12:00'))
  })
})

describe('rule 3: a change saves all of its parts or none', () => {
  test('new times and a new status are both saved', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', {
      startsAt: at('13:00'),
      endsAt: at('13:30'),
      status: 'confirmed',
    })
    expect(res.status).toBe(200)
    const a1 = await t.row('a1')
    expect(a1!.status).toBe('confirmed')
    expect(t.iso(a1!.starts_at)).toBe(at('13:00'))
  })

  test('when the new time overlaps, the new status is not saved either', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    await t.put('a2', 'calA', '12:00', '12:30')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', {
      startsAt: at('10:30'),
      endsAt: at('11:00'),
      status: 'confirmed',
    })
    expect(res.status).toBe(409)
    expect((await t.row('a2'))!.status).toBe('scheduled')
  })

  test.each([
    ['a start with no end', { startsAt: at('13:00'), status: 'confirmed' }],
    ['an end with no start', { endsAt: at('13:30'), status: 'confirmed' }],
    ['only a start', { startsAt: at('13:00') }],
  ])('%s is refused and nothing is saved', async (_label, body) => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', body)
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Give both a new start and a new end. Nothing was changed.')
    const a1 = await t.row('a1')
    expect(a1!.status).toBe('scheduled')
    expect(t.iso(a1!.starts_at)).toBe(at('10:00'))
  })

  test('an empty change is refused with a sentence', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', {})
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('There was nothing to change.')
  })

  test('the saved data refuses an end that is not after the start, even without the route', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const repo = new AppointmentsRepo(t.db, 'locA')
    expect(await repo.edit('a1', { startsAt: at('12:00'), endsAt: at('11:30') })).toBeUndefined()
    expect(await repo.edit('a1', { endsAt: at('09:30') })).toBeUndefined()
    expect(await repo.edit('a1', { startsAt: at('11:00') })).toBeUndefined()
    const a1 = await t.row('a1')
    expect([t.iso(a1!.starts_at), t.iso(a1!.ends_at)]).toEqual([at('10:00'), at('11:00')])
  })
})

describe('rule 4: status changes', () => {
  test('turning a cancelled appointment back on is refused when its time is taken', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { status: 'cancelled' })
    await t.put('a2', 'calA', '10:30', '11:00', { title: 'Took the slot' })
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', { status: 'scheduled' })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('This time overlaps "Took the slot" on the same calendar. Nothing was changed.')
    expect((await t.row('a1'))!.status).toBe('cancelled')
  })

  test('turning it back on when another appointment starts at the same moment is a 409, not a crash', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { status: 'cancelled' })
    await t.put('a2', 'calA', '10:00', '10:30', { title: 'Same start' })
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', { status: 'confirmed' })
    expect(res.status).toBe(409)
    expect((await t.row('a1'))!.status).toBe('cancelled')
  })

  test('turning it back on when the time is free is allowed', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { status: 'cancelled' })
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', { status: 'scheduled' })
    expect(res.status).toBe(200)
    expect((await t.row('a1'))!.status).toBe('scheduled')
  })

  test.each(['confirmed', 'completed', 'no_show', 'cancelled'])(
    'appointments that already overlap can still be marked %s',
    async (status) => {
      const t = await setup()
      await t.put('a1', 'calA', '10:00', '11:00')
      await t.put('a2', 'calA', '10:30', '11:30')
      const res = await t.call(t.staff(), 'PATCH', '/appointments/a2', { status })
      expect(res.status).toBe(200)
      expect((await t.row('a2'))!.status).toBe(status)
    },
  )

  test('an appointment in another location is not found and not changed', async () => {
    const t = await setup()
    await t.put('b1', 'calB', '10:00', '11:00', { loc: 'locB' })
    const res = await t.call(t.staff('locA'), 'PATCH', '/appointments/b1', { status: 'cancelled' })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('This appointment was not found. Nothing was changed.')
    expect((await t.row('b1'))!.status).toBe('scheduled')
  })
})

describe('rule 5: every way of booking gets the same check', () => {
  const visitor = { name: 'Web Visitor', email: 'visitor@example.test' }

  test('the public page refuses a time taken between its check and its save, without naming it', async () => {
    const t = await setup()
    t.beforeNext(/INSERT INTO appointments/, () => t.put('late', 'calA', '10:15', '10:45', { title: 'Private Name' }))
    const res = await t.call(t.publicApp, 'POST', '/locA/consult/book', { start: at('10:00'), end: at('10:30'), ...visitor })
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'slot taken' })
    expect(await t.count()).toBe(1)
  })

  test('the customer-chat AI is told the time was just taken, without naming it', async () => {
    const t = await setup()
    const tools = buildAgentTools({ db: t.db, locationId: 'locA', contactId: 'c-locA', allowWrites: true, now: () => NOW })
    t.beforeNext(/INSERT INTO appointments/, () => t.put('late', 'calA', '10:15', '10:45', { title: 'Private Name' }))
    const r = await tools.dispatch({ id: 'tu1', name: 'book_appointment', input: { start: at('10:00') } })
    expect(r.isError).toBe(true)
    expect(r.content).toBe('That time has just been taken. Please offer another open time.')
    expect(await t.count()).toBe(1)
  })

  test("the assistant's proposal is refused when the time overlaps, naming the other appointment", async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00', { title: 'Morning visit' })
    const tools = buildOperatorTools({ db: t.db, locationId: 'locA', allowWrites: true, now: () => NOW })
    const r = await tools.dispatch({ id: 'tu1', name: 'book_appointment', input: { contactId: 'c-locA', start: at('10:30') } })
    expect(r.isError).toBe(true)
    expect(r.content).toBe('That time overlaps "Morning visit" on Consults. Pick another time.')
    expect(tools.proposals).toHaveLength(0)
  })

  test('confirming an assistant booking after the time was taken books nothing', async () => {
    const t = await setup()
    const tools = buildOperatorTools({ db: t.db, locationId: 'locA', allowWrites: true, now: () => NOW })
    await tools.dispatch({ id: 'tu1', name: 'book_appointment', input: { contactId: 'c-locA', start: at('10:00') } })
    expect(tools.proposals).toHaveLength(1)
    const p = tools.proposals[0]!
    t.beforeNext(/INSERT INTO appointments/, () => t.put('late', 'calA', '10:15', '10:45', { title: 'Landed first' }))
    const r = await confirmOperatorWrite({ db: t.db, locationId: 'locA', now: () => NOW }, { verb: p.verb, params: p.params })
    expect(r.message).toBe('That time was just taken by another booking. Pick another open time. Nothing was booked.')
    expect(await t.count()).toBe(1)
  })
})

describe('rule 6: errors are sentences', () => {
  test('a booking whose end is before its start gets a sentence', async () => {
    const t = await setup()
    const res = await t.call(t.staff(), 'POST', '/appointments', book('calA', '11:00', '10:00'))
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('The end time must be after the start time.')
  })

  test('a move whose end is before its start gets a sentence', async () => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), 'PATCH', '/appointments/a1', { startsAt: at('11:00'), endsAt: at('10:00') })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('The end time must be after the start time.')
  })

  test.each([
    ['POST', '/appointments', { calendarId: 'calA', title: '', startsAt: at('10:00'), endsAt: at('10:30') }],
    ['POST', '/appointments', { calendarId: 'calA', title: 'x', startsAt: 'soon', endsAt: at('10:30') }],
    ['PATCH', '/appointments/a1', { status: 'maybe' }],
  ])('%s %s with bad input gets a sentence', async (method, path, body) => {
    const t = await setup()
    await t.put('a1', 'calA', '10:00', '11:00')
    const res = await t.call(t.staff(), method, path, body)
    expect(res.status).toBe(400)
    expect(typeof res.body.error).toBe('string')
    expect(res.body.error).toMatch(/\.$/)
  })
})

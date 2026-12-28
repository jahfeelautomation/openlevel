import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { isUniqueViolation } from '../lib/db-errors'
import type { TriggerType } from '../lib/automation-vocab'
import { eventKey } from '../lib/event-key'
import { dateLabel, zonedYmd } from '../lib/availability'
import { MOST_VISITS, REPEAT_EVERY, repeatTimes } from '../lib/visit-repeat'
import { AppointmentsRepo } from '../repos/appointments-repo'
import type { Appointment } from '../repos/appointments-repo'
import { CalendarsRepo } from '../repos/calendars-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import type { Database } from '../db/database'
import { OperatorsRepo } from '../repos/operators-repo'
import { safeTimezone } from '../notifications/settings'
import { type Notify, assigneeBefore, tellAssigned, tellBookingChanged } from '../notifications/people-alerts'

const APPOINTMENT_STATUS = ['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'] as const

// starts_at/ends_at are timestamptz NOT NULL columns. Validating them as real
// ISO datetimes (not just any non-empty string) keeps a typo like "soon" from
// reaching the DB as a 500, and the refine rejects a backwards appointment
// (end at or before start) that the plain unique double-book index wouldn't catch.
const END_AFTER_START = 'The end time must be after the start time.'

const visitAssigneeSchema = z.object({ assigneeId: z.string().trim().min(1).nullable() })

const createApptSchema = z
  .object({
    calendarId: z.string().min(1),
    title: z.string().min(1),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    contactId: z.string().nullable().optional(),
    locationText: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    assigneeId: z.string().trim().min(1).nullable().optional(),
    repeat: z.object({ every: z.enum(REPEAT_EVERY), times: z.number().int().min(2).max(MOST_VISITS) }).optional(),
  })
  .refine((v) => new Date(v.endsAt) > new Date(v.startsAt), {
    message: END_AFTER_START,
    path: ['endsAt'],
  })

const patchApptSchema = z
  .object({
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    status: z.enum(APPOINTMENT_STATUS).optional(),
    /** The status the person was looking at. A phone alert can be hours old. */
    was: z.enum(APPOINTMENT_STATUS).optional(),
  })
  // Only enforce ordering when a reschedule supplies both ends; a status-only
  // patch leaves both undefined and passes untouched.
  .refine((v) => v.startsAt === undefined || v.endsAt === undefined || new Date(v.endsAt) > new Date(v.startsAt), {
    message: END_AFTER_START,
    path: ['endsAt'],
  })

/** A place is both numbers or neither. */
const arriveSchema = z
  .object({ lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() })
  .refine((place) => (place.lat === undefined) === (place.lng === undefined))

/** A 400 whose error is a sentence a person can read, never a validation object. */
function sentenceOn400(fallback: string) {
  return (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
    if (result.success) return
    const first = result.error?.issues[0]?.message
    return c.json({ error: first === END_AFTER_START ? first : fallback }, 400)
  }
}

/** Why a booking or change wasn't saved: it overlaps another appointment. Staff
 *  see which one. Public pages and the customer-chat AI never use this. */
function overlapRefusal(c: Context<AppEnv>, other: Appointment | undefined, on?: string) {
  if (!other)
    return c.json(
      {
        error: 'This time was just taken. Check the calendar and try again. Nothing was changed.',
      },
      409,
    )
  return c.json(
    {
      error: on
        ? `The visit on ${on} overlaps "${other.title}" on the same calendar. Nothing was booked.`
        : `This time overlaps "${other.title}" on the same calendar. Nothing was changed.`,
      conflict: {
        id: other.id,
        title: other.title,
        starts_at: other.starts_at,
        ends_at: other.ends_at,
      },
    },
    409,
  )
}

const createCalSchema = z.object({
  name: z.string().min(1),
  color: z.string().min(1).optional(),
  durationMin: z.number().int().positive().optional(),
  position: z.number().int().optional(),
})

// A weekly open window in the calendar's timezone (weekday 0=Sun, 'HH:MM' wall
// clock). Matches AvailabilityWindow in lib/availability.
const availabilityWindowSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  start: z.string().regex(/^\d{1,2}:\d{2}$/),
  end: z.string().regex(/^\d{1,2}:\d{2}$/),
})

// Booking slugs live in a public URL, so keep them lowercase + URL-safe; the UI
// slugifies before sending. A null clears the slug (and so the public page).
const bookingSlugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'slug must be lowercase letters, numbers, or dashes')

const patchCalSchema = z.object({
  name: z.string().min(1).optional(),
  color: z.string().min(1).optional(),
  durationMin: z.number().int().positive().optional(),
  position: z.number().int().optional(),
  bookingEnabled: z.boolean().optional(),
  bookingSlug: bookingSlugSchema.nullable().optional(),
  timezone: z.string().min(1).optional(),
  slotIntervalMin: z.number().int().min(0).optional(),
  bufferMin: z.number().int().min(0).optional(),
  noticeMin: z.number().int().min(0).optional(),
  rollingDays: z.number().int().min(1).max(60).optional(),
  availability: z.array(availabilityWindowSchema).optional(),
  bookingHeadline: z.string().nullable().optional(),
  bookingBlurb: z.string().nullable().optional(),
})

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Calendars + appointments for the current location. Mounted behind
 * operatorAuth + locationAccess. The agenda UI reads GET / (calendars) and
 * GET /appointments?from&to (defaults: now .. +30d); POST /appointments books;
 * PATCH /appointments/:id reschedules ({startsAt,endsAt}) or sets {status}.
 */
/** The visit results that start automations of their own. */
const RESULT_TRIGGERS: Partial<Record<Appointment['status'], TriggerType>> = {
  completed: 'appointment_completed',
  no_show: 'appointment_no_show',
}

export function calendarsRoute(deps: { db: Database; dispatch?: WorkflowDispatch; notify?: Notify }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const calendars = await new CalendarsRepo(deps.db, loc).list()
    return c.json({ calendars })
  })

  app.post('/', zValidator('json', createCalSchema), async (c) => {
    const loc = c.get('locationId')
    const calendar = await new CalendarsRepo(deps.db, loc).create(c.req.valid('json'))
    return c.json({ ok: true, calendar }, 201)
  })

  // Patch a calendar — its name/color/duration AND its public-booking config
  // (enable, slug, timezone, weekly availability, interval/buffer/notice/window,
  // headline/blurb). A booking slug must be unique within the location.
  app.patch('/:id', zValidator('json', patchCalSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const patch = c.req.valid('json')
    if (Object.keys(patch).length === 0) return c.json({ error: 'empty patch' }, 400)

    const repo = new CalendarsRepo(deps.db, loc)
    // Slug-uniqueness guard: a non-null slug must be free, or already this one's.
    if (typeof patch.bookingSlug === 'string') {
      const owner = await repo.getByBookingSlug(patch.bookingSlug)
      if (owner && owner.id !== id) return c.json({ error: 'slug taken' }, 409)
    }
    const calendar = await repo.update(id, patch)
    if (!calendar) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, calendar })
  })

  app.get('/appointments', async (c) => {
    const loc = c.get('locationId')
    const now = new Date()
    const from = c.req.query('from') ?? now.toISOString()
    const to = c.req.query('to') ?? new Date(now.getTime() + THIRTY_DAYS_MS).toISOString()
    const appointments = await new AppointmentsRepo(deps.db, loc).listByRangeWithContact(from, to)
    return c.json({ appointments })
  })

  app.post(
    '/appointments',
    zValidator('json', createApptSchema, sentenceOn400('Check the calendar, title, start and end, then try again.')),
    async (c) => {
      const loc = c.get('locationId')
      const input = c.req.valid('json')
      // An appointment may only be booked on a calendar this location owns. The
      // lookup is scoped, so a foreign or missing calendarId is a 400 rather than
      // an appointment attached to another tenant's calendar.
      const calendar = await new CalendarsRepo(deps.db, loc).get(input.calendarId)
      if (!calendar) return c.json({ error: 'That calendar was not found. Nothing was booked.' }, 400)
      // The contact must be this location's too, or the booking (and the booking
      // automations it starts) would point at another location's customer.
      if (input.contactId && !(await new ContactsRepo(deps.db, loc).get(input.contactId))) {
        return c.json({ error: "That contact isn't in this location. Nothing was booked." }, 400)
      }
      if (input.assigneeId && !(await new OperatorsRepo(deps.db).hasAccess(input.assigneeId, loc))) {
        return c.json({ error: "That person isn't on this team. Nothing was booked." }, 400)
      }
      const repo = new AppointmentsRepo(deps.db, loc)
      const zone = safeTimezone(calendar.timezone ?? undefined)
      const visits = input.repeat ? repeatTimes(input, input.repeat.every, input.repeat.times, zone) : [input]
      if (visits.some((v, n) => n > 0 && new Date(v.startsAt) < new Date(visits[n - 1]!.endsAt)))
        return c.json({ error: 'Each visit has to end before the next one starts. Nothing was booked.' }, 400)
      let appointment: Appointment | undefined
      try {
        appointment = input.repeat ? (await repo.createSeries(input, visits))[0] : await repo.create(input)
      } catch (err) {
        // The same-start index refused it: another booking won at the same moment.
        if (!isUniqueViolation(err)) throw err
      }
      if (!appointment) {
        for (const v of visits) {
          const other = await repo.findOverlap(input.calendarId, v.startsAt, v.endsAt)
          if (other) return overlapRefusal(c, other, input.repeat && dateLabel(zonedYmd(new Date(v.startsAt), zone)))
        }
        return overlapRefusal(c, undefined)
      }
      // Booked, so the live booking automations start, once for this appointment.
      await deps.dispatch?.({
        locationId: loc,
        triggerType: 'appointment_booked',
        contactId: appointment.contact_id ?? null,
        eventKey: eventKey('appointment_booked', 'appointment', appointment.id),
        actorId: c.get('operatorId'),
      })
      await tellAssigned(deps, {
        what: 'appointment', loc, id: appointment.id, to: input.assigneeId ?? null, before: null, by: c.get('operatorId'),
      })
      return c.json({ ok: true, appointment, booked: visits.length }, 201)
    },
  )

  app.get('/appointments/:id', async (c) => {
    const appointment = await new AppointmentsRepo(deps.db, c.get('locationId')).get(c.req.param('id'))
    return appointment ? c.json({ appointment }) : c.json({ error: 'This appointment was not found.' }, 404)
  })

  // Who on the team is doing the visit. Null means nobody has been picked.
  app.put(
    '/appointments/:id/assignee',
    zValidator('json', visitAssigneeSchema, sentenceOn400('Pick someone on this team.')),
    async (c) => {
      const loc = c.get('locationId')
      const id = c.req.param('id')
      const { assigneeId } = c.req.valid('json')
      const before = await assigneeBefore(deps, 'appointment', loc, id)
      const appointment = await new AppointmentsRepo(deps.db, loc).setAssignee(id, assigneeId)
      if (appointment) {
        await tellAssigned(deps, { what: 'appointment', loc, id, to: assigneeId, before, by: c.get('operatorId') })
        return c.json({ ok: true, appointment })
      }
      if (assigneeId && !(await new OperatorsRepo(deps.db).hasAccess(assigneeId, loc))) {
        return c.json({ error: 'Pick someone on this team.' }, 400)
      }
      return c.json({ error: 'This appointment was not found. Nothing was changed.' }, 404)
    },
  )

  // Change the times, the status, or both. A change saves all of its parts or
  // none. Rules: workflows/appointments/CONTEXT.md.
  app.patch(
    '/appointments/:id',
    zValidator('json', patchApptSchema, sentenceOn400('Check the new times or status, then try again.')),
    async (c) => {
      const loc = c.get('locationId')
      const id = c.req.param('id')
      const body = c.req.valid('json')
      if (body.startsAt === undefined && body.endsAt === undefined && body.status === undefined)
        return c.json({ error: 'There was nothing to change.' }, 400)
      if ((body.startsAt === undefined) !== (body.endsAt === undefined))
        return c.json(
          {
            error: 'Give both a new start and a new end. Nothing was changed.',
          },
          400,
        )

      const repo = new AppointmentsRepo(deps.db, loc)
      const before = deps.notify || body.was ? await repo.get(id) : undefined
      if (body.was && before && before.status !== body.was)
        return c.json({ error: 'This appointment has changed since. Nothing was changed.' }, 409)
      let appointment: Appointment | undefined
      try {
        appointment = await repo.edit(id, body)
      } catch (err) {
        // The same-start index refused it: another booking won at the same moment.
        if (!isUniqueViolation(err)) throw err
      }
      if (appointment) {
        await tellBookingChanged(deps, { loc, id, before, after: appointment, by: c.get('operatorId') })
        // The key is the visit and its result, so marking it again only starts
        // what did not start the first time.
        const triggerType = body.status && RESULT_TRIGGERS[body.status]
        if (triggerType)
          await deps.dispatch?.({
            locationId: loc,
            triggerType,
            contactId: appointment.contact_id,
            eventKey: eventKey(triggerType, 'appointment', appointment.id),
            actorId: c.get('operatorId'),
          })
        return c.json({ ok: true, appointment })
      }

      const current = await repo.get(id)
      if (!current) return c.json({ error: 'This appointment was not found. Nothing was changed.' }, 404)
      return overlapRefusal(
        c,
        await repo.findOverlap(
          current.calendar_id,
          body.startsAt ?? current.starts_at,
          body.endsAt ?? current.ends_at,
          id,
        ),
      )
    },
  )

  // Cancel this visit and the later ones of its repeat.
  app.post('/appointments/:id/cancel-rest', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const repo = new AppointmentsRepo(deps.db, loc)
    const visit = await repo.get(id)
    if (!visit) return c.json({ error: 'This appointment was not found. Nothing was changed.' }, 404)
    if (!visit.series_id) return c.json({ error: 'This appointment does not repeat. Nothing was changed.' }, 409)
    const gone = await repo.cancelRest(id)
    const first = gone[0]
    if (first) {
      await tellBookingChanged(deps, {
        loc, id: first.id, before: { ...first, status: 'scheduled' }, after: first, by: c.get('operatorId'), later: gone.length - 1,
      })
    }
    return c.json({ ok: true, cancelled: gone.length })
  })

  const notFound = { error: 'This appointment was not found.' }

  app.post(
    '/appointments/:id/arrive',
    zValidator('json', arriveSchema, sentenceOn400('The place for this check-in is not valid. Nothing was changed.')),
    async (c) => {
      const repo = new AppointmentsRepo(deps.db, c.get('locationId'))
      const id = c.req.param('id')
      const { lat, lng } = c.req.valid('json')
      await repo.arrive(id, c.get('operatorId'), lat === undefined || lng === undefined ? undefined : { lat, lng })
      const appointment = await repo.get(id)
      if (!appointment) return c.json(notFound, 404)
      if (!appointment.arrived_at)
        return c.json({ error: 'This appointment is cancelled, so you cannot check in. Nothing was changed.' }, 409)
      return c.json({ appointment })
    },
  )

  app.post('/appointments/:id/leave', async (c) => {
    const repo = new AppointmentsRepo(deps.db, c.get('locationId'))
    const id = c.req.param('id')
    await repo.leave(id)
    const appointment = await repo.get(id)
    if (!appointment) return c.json(notFound, 404)
    if (!appointment.arrived_at)
      return c.json({ error: 'Nobody has checked in at this appointment yet. Nothing was changed.' }, 409)
    return c.json({ appointment })
  })

  app.delete('/appointments/:id/arrive', async (c) => {
    const repo = new AppointmentsRepo(deps.db, c.get('locationId'))
    const id = c.req.param('id')
    await repo.undoArrive(id)
    const appointment = await repo.get(id)
    return appointment ? c.json({ appointment }) : c.json(notFound, 404)
  })

  return app
}

import { nanoid } from 'nanoid'
import type { VisitTime } from '../lib/visit-repeat'
import { LocationScopedRepo } from './base-repo'
import { inCharge } from './in-charge'

export interface Appointment {
  id: string
  location_id: string
  calendar_id: string
  contact_id: string | null
  title: string
  starts_at: string
  ends_at: string
  status: string
  location_text: string | null
  notes: string | null
  created_at: string
  updated_at: string
  arrived_at: string | null
  arrived_by: string | null
  arrived_lat: number | null
  arrived_lng: number | null
  left_at: string | null
  /** The name of the person who checked in. Only `get` and the list with contacts fill it. */
  arrived_by_name?: string | null
  /** Who on the team is doing the visit, or null when nobody was picked. */
  assignee: string | null
  /** Their name. Filled in the same places as `arrived_by_name`. */
  assignee_name?: string | null
  /** Shared by the visits of one repeat. Null for a single visit. */
  series_id: string | null
}

export interface AppointmentWithContact extends Appointment {
  contact_name: string | null
}

export interface AppointmentInput {
  calendarId: string
  title: string
  startsAt: string
  endsAt: string
  contactId?: string | null
  locationText?: string | null
  notes?: string | null
  assigneeId?: string | null
}

export class AppointmentsRepo extends LocationScopedRepo {
  /** Appointments whose start falls in [from, to). Ordered chronologically. */
  listByRange(fromISO: string, toISO: string): Promise<Appointment[]> {
    return this.scopedSelect<Appointment>(
      'SELECT * FROM appointments WHERE starts_at >= $2 AND starts_at < $3 ORDER BY starts_at',
      [fromISO, toISO],
    )
  }

  /**
   * Like listByRange, with the booked contact's name attached (null when there is no
   * contact). The contact join also matches on location, so a name never comes from
   * another location. Uses a JOIN, so it goes through db.query directly (the base-repo
   * escape hatch) while still filtering on this.locationId as $1.
   */
  listByRangeWithContact(fromISO: string, toISO: string): Promise<AppointmentWithContact[]> {
    return this.db.query<AppointmentWithContact>(
      `SELECT a.*, c.name AS contact_name, o.name AS arrived_by_name, s.name AS assignee_name,
              ${inCharge('a', 'a.contact_id', 'a.assignee')}
         FROM appointments a
         LEFT JOIN contacts c ON c.id = a.contact_id AND c.location_id = a.location_id
        LEFT JOIN operators o ON o.id = a.arrived_by
        LEFT JOIN operators s ON s.id = a.assignee
        WHERE a.location_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3
        ORDER BY a.starts_at`,
      [this.locationId, fromISO, toISO],
    )
  }

  /** The busy set for ONE calendar in [from, to), excluding cancelled
   *  appointments — what a public booking page must keep its slots clear of. */
  listByCalendarRange(calendarId: string, fromISO: string, toISO: string): Promise<Appointment[]> {
    return this.scopedSelect<Appointment>(
      `SELECT * FROM appointments
        WHERE calendar_id=$2 AND starts_at >= $3 AND starts_at < $4 AND status <> 'cancelled'
        ORDER BY starts_at`,
      [calendarId, fromISO, toISO],
    )
  }

  async get(id: string): Promise<Appointment | undefined> {
    const rows = await this.scopedSelect<Appointment>(
      `SELECT a.*, o.name AS arrived_by_name, s.name AS assignee_name
         FROM appointments a LEFT JOIN operators o ON o.id = a.arrived_by
         LEFT JOIN operators s ON s.id = a.assignee
        WHERE a.id = $2`,
      [id],
    )
    return rows[0]
  }

  /**
   * The first live appointment on this calendar that overlaps [startsAt, endsAt),
   * leaving out `exceptId`. Touching ends (one ends as the next starts) don't count.
   * Used to say which appointment blocked a save.
   */
  async findOverlap(
    calendarId: string,
    startsAt: string,
    endsAt: string,
    exceptId = '',
  ): Promise<Appointment | undefined> {
    const rows = await this.scopedSelect<Appointment>(
      `SELECT * FROM appointments
        WHERE calendar_id=$2 AND id <> $5 AND status <> 'cancelled'
          AND starts_at < $4::timestamptz AND ends_at > $3::timestamptz
        ORDER BY starts_at LIMIT 1`,
      [calendarId, startsAt, endsAt, exceptId],
    )
    return rows[0]
  }

  /**
   * Book an appointment, unless it would overlap another live appointment on the
   * same calendar. The check is part of the insert, so it is one SQL statement.
   * Returns undefined when it overlaps; `findOverlap` says with what.
   */
  async create(input: AppointmentInput): Promise<Appointment | undefined> {
    const id = nanoid()
    const rows = await this.scopedWrite<Appointment>(
      `INSERT INTO appointments
        (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, location_text, notes, assignee)
       SELECT $2::text, $1::text, $3::text, $4::text, $5::text, $6::timestamptz, $7::timestamptz, $8::text, $9::text, $10::text
        WHERE NOT EXISTS (
          SELECT 1 FROM appointments o
           WHERE o.location_id=$1 AND o.calendar_id=$3 AND o.status <> 'cancelled'
             AND o.starts_at < $7::timestamptz AND o.ends_at > $6::timestamptz)
       RETURNING *`,
      [
        id,
        input.calendarId,
        input.contactId ?? null,
        input.title,
        input.startsAt,
        input.endsAt,
        input.locationText ?? null,
        input.notes ?? null,
        input.assigneeId ?? null,
      ],
    )
    return rows[0]
  }

  /**
   * Book every visit of a repeat, or none of them when one overlaps a live
   * appointment. One SQL statement. Returns them in order, or [] when refused.
   */
  async createSeries(input: AppointmentInput, visits: VisitTime[]): Promise<Appointment[]> {
    const rows = await this.scopedWrite<Appointment>(
      `WITH v AS (SELECT * FROM unnest($2::text[], $3::timestamptz[], $4::timestamptz[]) AS t(id, starts_at, ends_at))
       INSERT INTO appointments
        (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, location_text, notes, assignee, series_id)
       SELECT v.id, $1::text, $5::text, $6::text, $7::text, v.starts_at, v.ends_at, $8::text, $9::text, $10::text, $11::text
         FROM v
        WHERE NOT EXISTS (
          SELECT 1 FROM appointments o JOIN v w ON o.starts_at < w.ends_at AND o.ends_at > w.starts_at
           WHERE o.location_id=$1 AND o.calendar_id=$5 AND o.status <> 'cancelled')
       RETURNING *`,
      [
        visits.map(() => nanoid()),
        visits.map((v) => v.startsAt),
        visits.map((v) => v.endsAt),
        input.calendarId,
        input.contactId ?? null,
        input.title,
        input.locationText ?? null,
        input.notes ?? null,
        input.assigneeId ?? null,
        nanoid(),
      ],
    )
    return rows.sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at))
  }

  /** Cancel this visit and the later ones of its repeat that are still to come.
   *  Visits that are done, missed or already arrived at stay as they are. */
  async cancelRest(id: string): Promise<Appointment[]> {
    const rows = await this.scopedWrite<Appointment>(
      `UPDATE appointments a SET status = 'cancelled', updated_at = now()
         FROM appointments f
        WHERE a.location_id=$1 AND f.location_id=$1 AND f.id=$2 AND a.series_id = f.series_id
          AND a.starts_at >= f.starts_at AND a.status IN ('scheduled','confirmed') AND a.arrived_at IS NULL
        RETURNING a.*`,
      [id],
    )
    return rows.sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at))
  }

  /**
   * Change an appointment's times, status, or both, in one SQL statement, so a
   * change saves all of its parts or none. The overlap check runs only when the
   * result holds time (not cancelled) and either the times change or the
   * appointment was cancelled. So marking two appointments that already overlap
   * as done, or cancelling one, is never blocked. Returns undefined when the
   * appointment isn't in this location or the change would overlap.
   */
  async edit(
    id: string,
    change: { startsAt?: string; endsAt?: string; status?: string },
  ): Promise<Appointment | undefined> {
    const rows = await this.scopedWrite<Appointment>(
      `UPDATE appointments a SET
          starts_at = COALESCE($2::timestamptz, a.starts_at),
          ends_at = COALESCE($3::timestamptz, a.ends_at),
          status = COALESCE($4::text, a.status),
          updated_at = now()
        WHERE a.location_id=$1 AND a.id=$5
          AND COALESCE($3::timestamptz, a.ends_at) > COALESCE($2::timestamptz, a.starts_at)
          AND (
            COALESCE($4::text, a.status) = 'cancelled'
            OR (a.status <> 'cancelled'
                AND COALESCE($2::timestamptz, a.starts_at) = a.starts_at
                AND COALESCE($3::timestamptz, a.ends_at) = a.ends_at)
            OR NOT EXISTS (
              SELECT 1 FROM appointments o
               WHERE o.location_id=$1 AND o.calendar_id=a.calendar_id AND o.id <> a.id
                 AND o.status <> 'cancelled'
                 AND o.starts_at < COALESCE($3::timestamptz, a.ends_at)
                 AND o.ends_at > COALESCE($2::timestamptz, a.starts_at)))
        RETURNING *`,
      [change.startsAt ?? null, change.endsAt ?? null, change.status ?? null, id],
    )
    return rows[0]
  }

  /** Set only the status. Same checks as `edit`. */
  setStatus(id: string, status: string): Promise<Appointment | undefined> {
    return this.edit(id, { status })
  }

  /** Checks someone in, keeping the first arrival. A cancelled appointment stays as it is. */
  /** Gives the visit to someone on this team, or to nobody. Undefined when the visit or the person is not here. */
  async setAssignee(id: string, assigneeId: string | null): Promise<Appointment | undefined> {
    const [saved] = await this.db.query<{ id: string }>(
      `UPDATE appointments SET assignee = $2::text, updated_at = now()
        WHERE location_id = $1 AND id = $3
          AND ($2::text IS NULL OR EXISTS (
            SELECT 1 FROM operator_locations ol WHERE ol.operator_id = $2::text AND ol.location_id = $1))
        RETURNING id`,
      [this.locationId, assigneeId, id],
    )
    return saved ? this.get(id) : undefined
  }

  async arrive(id: string, by: string, place?: { lat: number; lng: number }): Promise<void> {
    await this.scopedWrite(
      `UPDATE appointments SET arrived_at = now(), arrived_by = $3, arrived_lat = $4, arrived_lng = $5, updated_at = now()
        WHERE location_id = $1 AND id = $2 AND arrived_at IS NULL AND status <> 'cancelled'`,
      [id, by, place?.lat ?? null, place?.lng ?? null],
    )
  }

  /** Saves when they left, once, and only after someone arrived. */
  async leave(id: string): Promise<void> {
    await this.scopedWrite(
      `UPDATE appointments SET left_at = now(), updated_at = now()
        WHERE location_id = $1 AND id = $2 AND arrived_at IS NOT NULL AND left_at IS NULL`,
      [id],
    )
  }

  /** Takes a check-in back, with its place and the time they left. */
  async undoArrive(id: string): Promise<void> {
    await this.scopedWrite(
      `UPDATE appointments SET arrived_at = NULL, arrived_by = NULL, arrived_lat = NULL, arrived_lng = NULL,
          left_at = NULL, updated_at = now()
        WHERE location_id = $1 AND id = $2`,
      [id],
    )
  }
}

import { z } from 'zod'

/**
 * A saved contact list is a saved filter, not a saved set of people: who is in it is worked out
 * each time it is used (workflows/contact-lists/CONTEXT.md). Every condition must hold (AND).
 *
 * The schema is strict, on write AND on read: a filter with a key this code does not know is
 * refused, never read with that condition dropped, because dropping a condition widens the list.
 */

const tag = z.string().trim().min(1).max(100)
const tags = z.array(tag).max(50)
const days = z.number().int().min(1).max(3650)

const filterShape = z
  .object({
    tags: z
      .object({
        /** Has every one of these tags. */
        all: tags.optional(),
        /** Has at least one of these tags. */
        any: tags.optional(),
        /** Has none of these tags. */
        none: tags.optional(),
      })
      .strict()
      .optional(),
    /** A team member's id, or null for contacts nobody owns. */
    ownerId: z.string().min(1).nullable().optional(),
    /** Has an OPEN deal in this pipeline stage. */
    stageId: z.string().min(1).optional(),
    /** Some activity within the last N days (see lastActivitySql). */
    activeWithinDays: days.optional(),
    /** No activity in the last N days. */
    inactiveForDays: days.optional(),
  })
  .strict()

export type ListFilter = z.infer<typeof filterShape>

/** The filter as saved: strict, and with at least one condition (an empty filter would mean everyone). */
export const listFilterSchema = filterShape.refine((f) => conditionCount(f) > 0, {
  message: 'A list needs at least one condition.',
})

export function conditionCount(f: ListFilter): number {
  return (
    (f.tags?.all?.length ? 1 : 0) +
    (f.tags?.any?.length ? 1 : 0) +
    (f.tags?.none?.length ? 1 : 0) +
    (f.ownerId !== undefined ? 1 : 0) +
    (f.stageId !== undefined ? 1 : 0) +
    (f.activeWithinDays !== undefined ? 1 : 0) +
    (f.inactiveForDays !== undefined ? 1 : 0)
  )
}

/** Read a stored filter. Anything that does not pass the strict schema is refused, never loosened. */
export function readListFilter(raw: unknown): { ok: true; filter: ListFilter } | { ok: false } {
  const parsed = listFilterSchema.safeParse(raw)
  return parsed.success ? { ok: true, filter: parsed.data } : { ok: false }
}

/**
 * A contact's last activity: the newest timeline row for them that a person, the contact, the
 * assistant or the public made, or when they were added if newer. Rows an automation made
 * (actor 'automation', or any 'automation_action') never count, so an automation logging steps
 * cannot keep a contact "active". Every subquery is pinned to the location ($1).
 */
export const lastActivitySql = `GREATEST(
  COALESCE(c.created_at, '-infinity'::timestamptz),
  COALESCE((SELECT max(t.occurred_at) FROM timeline_events t
             WHERE t.location_id = $1 AND t.contact_id = c.id
               AND t.type <> 'automation_action'
               AND t.actor_type IS DISTINCT FROM 'automation'), '-infinity'::timestamptz))`

/**
 * The one place a filter becomes SQL. Returns conditions on the contacts row aliased `c`, joined
 * with AND, and their params, numbered from `firstParam` up. The caller's query must already have
 * the location as $1 and filter `c.location_id = $1 AND c.archived_at IS NULL`. `at` is "now".
 * Tags match exactly, as campaigns' tag audience always has.
 */
export function compileListFilter(
  filter: ListFilter,
  firstParam: number,
  at: Date,
): { sql: string; params: unknown[] } {
  const where: string[] = []
  const params: unknown[] = []
  const p = (v: unknown) => {
    params.push(v)
    return `$${firstParam + params.length - 1}`
  }
  if (filter.tags?.all?.length) where.push(`COALESCE(c.tags, '{}') @> ${p(filter.tags.all)}::text[]`)
  if (filter.tags?.any?.length) where.push(`COALESCE(c.tags, '{}') && ${p(filter.tags.any)}::text[]`)
  if (filter.tags?.none?.length) where.push(`NOT (COALESCE(c.tags, '{}') && ${p(filter.tags.none)}::text[])`)
  if (filter.ownerId !== undefined) {
    where.push(filter.ownerId === null ? 'c.owner_id IS NULL' : `c.owner_id = ${p(filter.ownerId)}`)
  }
  if (filter.stageId !== undefined) {
    where.push(`EXISTS (SELECT 1 FROM opportunities o
                         WHERE o.location_id = $1 AND o.contact_id = c.id
                           AND o.stage_id = ${p(filter.stageId)} AND o.status = 'open')`)
  }
  if (filter.activeWithinDays !== undefined || filter.inactiveForDays !== undefined) {
    const now = p(at.toISOString())
    if (filter.activeWithinDays !== undefined) {
      where.push(`${lastActivitySql} >= ${now}::timestamptz - (${p(filter.activeWithinDays)}::int * interval '1 day')`)
    }
    if (filter.inactiveForDays !== undefined) {
      where.push(`${lastActivitySql} < ${now}::timestamptz - (${p(filter.inactiveForDays)}::int * interval '1 day')`)
    }
  }
  // The schema refuses an empty filter; this is the second lock. An empty WHERE would mean everyone.
  if (where.length === 0) throw new Error('a contact list filter with no conditions matches no one by design')
  return { sql: where.join(' AND '), params }
}

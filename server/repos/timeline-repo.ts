import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

/** Who made a timeline entry, as the app reads it: kind of maker plus display names only. */
export interface TimelineEvent {
  id: string
  location_id: string
  contact_id: string | null
  type: string
  ref_table: string | null
  ref_id: string | null
  payload: Record<string, unknown>
  occurred_at: string
  /** null when nobody was saved with the row: rows from before this was recorded, or code that cannot know. */
  actor_type: TimelineActor['type'] | null
  /** The person's name (only someone with access to this location) or the automation's name (only this location's). */
  actor_name: string | null
  /** Whether a person approved what the assistant drafted. */
  approved: boolean
  /** That person's name, under the same rule as actor_name. */
  approved_by_name: string | null
}

/**
 * Who made a timeline entry (workflows/who-made-it/CONTEXT.md). Every caller says, and says
 * only what it knows for certain. `null` means the code cannot know, and the row names nobody.
 */
export type TimelineActor =
  | { type: 'person'; operatorId: string }
  | { type: 'assistant'; approvedBy: string | null }
  | { type: 'automation'; workflowId: string }
  | { type: 'contact' }
  | { type: 'public' }

export interface TimelineInput {
  contactId: string | null
  type: string
  refTable?: string
  refId?: string
  payload?: Record<string, unknown>
  actor: TimelineActor | null
}

export function actorColumns(actor: TimelineActor | null): [string | null, string | null, string | null] {
  if (!actor) return [null, null, null]
  if (actor.type === 'person') return ['person', actor.operatorId, null]
  if (actor.type === 'automation') return ['automation', actor.workflowId, null]
  if (actor.type === 'assistant') return ['assistant', null, actor.approvedBy]
  return [actor.type, null, null]
}

/** A display name for an operator id, only if that person has access to the row's location. */
const teamName = (idColumn: string) =>
  `(SELECT o.name FROM operators o
     JOIN operator_locations ol ON ol.operator_id = o.id AND ol.location_id = t.location_id
    WHERE o.id = ${idColumn})`

export class TimelineRepo extends LocationScopedRepo {
  async add(input: TimelineInput): Promise<{ id: string }> {
    const id = nanoid()
    const rows = await this.db.query<{ id: string }>(
      `INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type, actor_id, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [
        id,
        this.locationId,
        input.contactId,
        input.type,
        input.refTable ?? null,
        input.refId ?? null,
        input.payload ?? {},
        ...actorColumns(input.actor),
      ],
    )
    return rows[0]!
  }

  /** Newest first. Names who made each row by name only: never an id, email or role. */
  listByContact(contactId: string, limit = 100): Promise<TimelineEvent[]> {
    return this.db.query<TimelineEvent>(
      `SELECT t.id, t.location_id, t.contact_id, t.type, t.ref_table, t.ref_id, t.payload, t.occurred_at,
              t.actor_type,
              CASE t.actor_type
                WHEN 'person' THEN ${teamName('t.actor_id')}
                WHEN 'automation' THEN (SELECT w.name FROM workflows w WHERE w.location_id = t.location_id AND w.id = t.actor_id)
              END AS actor_name,
              (t.actor_type = 'assistant' AND t.approved_by IS NOT NULL) AS approved,
              CASE WHEN t.actor_type = 'assistant' THEN ${teamName('t.approved_by')} END AS approved_by_name
         FROM timeline_events t
        WHERE t.location_id = $1 AND t.contact_id = $2
        ORDER BY t.occurred_at DESC
        LIMIT $3`,
      [this.locationId, contactId, limit],
    )
  }
}

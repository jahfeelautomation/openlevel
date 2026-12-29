import { CONTACT_NAME } from './contact-name'
import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'
import { inCharge } from './in-charge'
import { QUIET_SINCE } from './quiet-since'

export interface Opportunity {
  id: string
  location_id: string
  pipeline_id: string
  stage_id: string
  contact_id: string | null
  name: string
  value_cents: number
  status: string
  source: string | null
  assignee: string | null
  position: number
  created_at: string
  updated_at: string
}

export interface NamedOpportunity extends Opportunity {
  contact_name: string | null
  /** The last contact, when an open deal has gone quiet. Null when it has not. */
  quiet_since: string | null
}

export interface OpportunityInput {
  pipelineId: string
  stageId: string
  name: string
  contactId?: string | null
  valueCents?: number
  source?: string | null
  assignee?: string | null
}

export interface OpportunityPatch {
  name?: string
  valueCents?: number
  contactId?: string | null
  source?: string | null
  assignee?: string | null
}

export class OpportunitiesRepo extends LocationScopedRepo {
  listByPipeline(pipelineId: string): Promise<NamedOpportunity[]> {
    return this.db.query<NamedOpportunity>(
      `SELECT t.*, ${CONTACT_NAME}, ${QUIET_SINCE} AS quiet_since FROM opportunities t
       WHERE t.location_id=$1 AND t.pipeline_id=$2 ORDER BY t.position, t.created_at DESC`,
      [this.locationId, pipelineId],
    )
  }

  /** Open deals in every pipeline that nobody has been in touch about, the biggest first. */
  quiet(): Promise<(NamedOpportunity & { in_charge: string | null })[]> {
    return this.db.query(
      `SELECT * FROM (SELECT t.*, ${CONTACT_NAME}, ${QUIET_SINCE} AS quiet_since,
                ${inCharge('t', 't.contact_id', 't.assignee')}
         FROM opportunities t WHERE t.location_id=$1 AND t.status='open') q
        WHERE quiet_since IS NOT NULL ORDER BY value_cents DESC, quiet_since, id`,
      [this.locationId],
    )
  }

  async get(id: string): Promise<NamedOpportunity | undefined> {
    const rows = await this.db.query<NamedOpportunity>(
      `SELECT t.*, ${CONTACT_NAME}, ${QUIET_SINCE} AS quiet_since FROM opportunities t WHERE t.location_id=$1 AND t.id=$2`,
      [this.locationId, id],
    )
    return rows[0]
  }

  /**
   * Undefined when the contact isn't in this location. The contact check and
   * the insert are one statement, so a contact removed in between still counts.
   */
  async create(input: OpportunityInput): Promise<Opportunity | undefined> {
    const id = nanoid()
    const rows = await this.scopedWrite<Opportunity>(
      `INSERT INTO opportunities
        (id, location_id, pipeline_id, stage_id, contact_id, name, value_cents, source, assignee)
       SELECT $2,$1,$3,$4,$5::text,$6,$7::bigint,$8,$9
       WHERE $5::text IS NULL OR EXISTS (SELECT 1 FROM contacts WHERE location_id=$1 AND id=$5::text)
       RETURNING *`,
      [
        id,
        input.pipelineId,
        input.stageId,
        input.contactId ?? null,
        input.name,
        input.valueCents ?? 0,
        input.source ?? null,
        input.assignee ?? null,
      ],
    )
    return rows[0]
  }

  /** Move a card to another stage (the kanban drag-drop). */
  async move(id: string, stageId: string, source = 'manual'): Promise<Opportunity | undefined> {
    return (await this.moveReporting(id, stageId, source)).opportunity
  }

  /**
   * Move a deal to another stage of its own pipeline and say whether it moved. A real
   * move is saved as a stage move in the same statement, and `moveId` is that row's ID,
   * which keys the "Deal moved to a stage" trigger. A move to the stage the deal is
   * already in, or to a stage outside its pipeline or this location, changes nothing
   * and gives `moveId: null`. Two moves to the same stage at once save one: the second
   * finds the deal already there. `opportunity` is undefined when the deal is not here.
   */
  async moveReporting(
    id: string,
    stageId: string,
    source: string,
  ): Promise<{ opportunity: Opportunity | undefined; moveId: string | null }> {
    const moveId = nanoid()
    const rows = await this.scopedWrite<Opportunity>(
      `WITH moved AS (
         UPDATE opportunities o SET stage_id=$2, updated_at=now()
          WHERE o.location_id=$1 AND o.id=$3 AND o.stage_id IS DISTINCT FROM $2
            AND EXISTS (SELECT 1 FROM pipeline_stages s
                         WHERE s.id=$2 AND s.location_id=$1 AND s.pipeline_id=o.pipeline_id)
          RETURNING o.*
       ), logged AS (
         INSERT INTO opportunity_stage_moves (id, location_id, opportunity_id, stage_id, source)
         SELECT $4::text, $1::text, id, $2::text, $5::text FROM moved
       )
       SELECT * FROM moved`,
      [stageId, id, moveId, source],
    )
    if (rows[0]) return { opportunity: rows[0], moveId }
    return { opportunity: await this.get(id), moveId: null }
  }

  /** Set a deal's status (the seed and older callers). Saved as a status change like any other. */
  async setStatus(id: string, status: string, source = 'manual'): Promise<Opportunity | undefined> {
    return (await this.setStatusReporting(id, status, source)).opportunity
  }

  /**
   * Set a deal's status and say whether it changed. A real change is saved as a status
   * change in the same statement, and `changeId` is that row's ID, which keys the "Deal
   * status changed" trigger. The status it already has, or a status deals don't have,
   * changes nothing and gives `changeId: null`. Two changes to the same status at once
   * save one: the second finds the deal already there. `opportunity` is undefined when
   * the deal is not here.
   */
  /** This location's lost deals counted by reason, most common first (workflows/deal-lost-reason/CONTEXT.md). */
  async lostReasons(): Promise<{ reason: string; count: number }[]> {
    return this.scopedSelect<{ reason: string; count: number }>(
      `SELECT mode() WITHIN GROUP (ORDER BY btrim(lost_reason)) AS reason, COUNT(*)::int AS count
         FROM opportunities
        WHERE status = 'lost' AND lost_reason IS NOT NULL AND btrim(lost_reason) <> ''
        GROUP BY lower(btrim(lost_reason))
        ORDER BY count DESC, reason ASC
        LIMIT 50`,
      [],
    )
  }

  async setStatusReporting(
    id: string,
    status: string,
    source: string,
    /** Why it was lost, only with 'lost' (workflows/deal-lost-reason/CONTEXT.md). Any other status clears it. */
    lostReason: string | null = null,
  ): Promise<{ opportunity: Opportunity | undefined; changeId: string | null }> {
    const changeId = nanoid()
    const rows = await this.scopedWrite<Opportunity>(
      `WITH changed AS (
         UPDATE opportunities o
            SET status=$2, updated_at=now(), lost_reason = CASE WHEN $2 = 'lost' THEN $6::text ELSE NULL END
          WHERE o.location_id=$1 AND o.id=$3 AND o.status IS DISTINCT FROM $2
            AND $2 IN ('open', 'won', 'lost', 'abandoned')
          RETURNING o.*
       ), logged AS (
         INSERT INTO opportunity_status_changes (id, location_id, opportunity_id, status, source, reason)
         SELECT $4::text, $1::text, id, $2::text, $5::text, CASE WHEN $2 = 'lost' THEN $6::text ELSE NULL END FROM changed
       )
       SELECT * FROM changed`,
      [status, id, changeId, source, lostReason],
    )
    if (rows[0]) return { opportunity: rows[0], changeId }
    return { opportunity: await this.get(id), changeId: null }
  }

  /**
   * Partial field edit. Only the keys actually provided are written, so passing
   * contactId / source / assignee = null genuinely CLEARS them (detach the
   * contact, drop the source, unassign). The old COALESCE form could never clear
   * a column — null meant "keep the current value" — so a deliberate detach was
   * silently ignored. An absent key (undefined) is left untouched. An empty patch
   * writes nothing and returns the row as it is. A new contact must be in this
   * location, checked in the same statement; otherwise nothing is saved and the
   * result is undefined, as it is when the id is not in this location. Columns
   * are numbered from $2 because $1 is the location; id is pinned last.
   */
  async update(id: string, patch: OpportunityPatch): Promise<Opportunity | undefined> {
    const sets: string[] = []
    const extra: unknown[] = []
    const push = (col: string, value: unknown) => {
      extra.push(value)
      sets.push(`${col}=$${extra.length + 1}`) // +1 because $1 is the location
    }
    if (patch.name !== undefined) push('name', patch.name)
    if (patch.valueCents !== undefined) push('value_cents', patch.valueCents)
    if (patch.contactId !== undefined) push('contact_id', patch.contactId)
    if (patch.source !== undefined) push('source', patch.source)
    if (patch.assignee !== undefined) push('assignee', patch.assignee)
    if (sets.length === 0) return this.get(id)
    // The contact's parameter number, when a new contact is being set.
    const contactParam = typeof patch.contactId === 'string' ? sets.findIndex((s) => s.startsWith('contact_id=')) : -1
    sets.push('updated_at=now()')

    extra.push(id)
    const idParam = extra.length + 1
    const contactHere = contactParam >= 0
      ? ` AND EXISTS (SELECT 1 FROM contacts WHERE location_id=$1 AND id=$${contactParam + 2})`
      : ''
    const rows = await this.scopedWrite<Opportunity>(
      `UPDATE opportunities SET ${sets.join(', ')} WHERE location_id=$1 AND id=$${idParam}${contactHere} RETURNING *`,
      extra,
    )
    return rows[0]
  }
}

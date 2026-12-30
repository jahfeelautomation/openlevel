import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { LocationScopedRepo } from './base-repo'

/** 'stopped' ended early: they replied, someone took them out, or two contacts were merged. */
export type RunStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'

/** One per-action result in a run's append-only log. */
export interface WorkflowRunStep {
  position: number
  type: string
  status: 'done' | 'skipped' | 'waiting' | 'failed'
  detail: string
}

export interface WorkflowRun {
  id: string
  location_id: string
  workflow_id: string
  contact_id: string | null
  trigger_type: string
  status: string
  steps: WorkflowRunStep[]
  started_at: string
  finished_at: string | null
}

/** Someone in an automation right now, or an automation someone is in. */
export interface ActiveRun {
  id: string
  workflow_id: string
  workflow_name: string
  contact_id: string | null
  contact_name: string | null
  status: string
  started_at: string
  /** When its next step is due, while it waits. */
  resume_at: string | null
  /** The automation was turned off, so nothing happens until it is on again. */
  paused: boolean
  /** The teammate who added them; null when something that happened did. */
  added_by_name: string | null
}

/** A step as it was when the run started. Its position is its index. */
export interface RunAction {
  type: string
  config: Record<string, unknown>
}

export interface WorkflowRunInput {
  workflowId: string
  contactId: string | null
  triggerType: string
  actions: RunAction[]
  /** True when the workflow must stay live for the run to keep going. */
  requiresLive: boolean
  /** Identifies the event that started the run; null when there isn't one. */
  eventKey: string | null
  /** The teammate who put this person in by hand; null when an event did. */
  addedBy?: string | null
  token: string
  claimExpiresAt: Date
}

/** A run this worker took over, with what it needs to continue. */
export interface ClaimedRun {
  run: WorkflowRun
  actions: RunAction[]
  position: number
  attempts: number
}

/** Proof that a worker still holds a run, and which step it is on. */
export interface RunClaim {
  runId: string
  token: string
  position: number
}

/** A message an automation writes to the timeline. Nothing is sent. */
export interface LoggedMessage {
  action: 'send_sms' | 'send_email'
  channel: 'sms' | 'email'
  subject: string | null
  body: string
  /** 'logged' while the location's automation sending is off: nothing was sent. Otherwise what the provider said. */
  status: 'logged' | 'sent' | 'failed' | 'uncertain'
  /** The automation send, when one was made. */
  sendId?: string
}

/** What a step changes, saved in the same statement as the step's result. */
export type StepEffect =
  | { kind: 'add_tag'; contactId: string; tag: string }
  | { kind: 'remove_tag'; contactId: string; tag: string }
  | { kind: 'move_deal'; dealId: string; stageId: string }
  | { kind: 'assign_owner'; contactId: string; operatorId: string }
  | { kind: 'log_activity'; contactId: string; payload: LoggedMessage }
  | { kind: 'create_task'; contactId: string; title: string; dueAt: string | null }

/** A text or email an automation step sent, or tried to (workflows/automation-send/CONTEXT.md). */
export interface AutomationSend {
  id: string
  run_id: string
  position: number
  contact_id: string | null
  channel: 'sms' | 'email'
  address: string
  subject: string | null
  body: string
  status: 'sending' | 'sent' | 'failed' | 'uncertain'
  detail: string | null
}

export interface NewAutomationSend {
  /** Made by the caller, because an email's unsubscribe link carries it. */
  id: string
  contactId: string
  channel: 'sms' | 'email'
  address: string
  subject: string | null
  body: string
  /** The normalized address, as opt-outs store it. */
  optOutKey: string
}

const SEND_COLUMNS = 'id, run_id, position, contact_id, channel, address, subject, body, status, detail'

// The fields the app sees. The engine's own columns are deliberately left out.
const RUN_COLUMNS =
  'id, location_id, workflow_id, contact_id, trigger_type, status, steps, started_at, finished_at'

// Params: $1 location, $2 run id, $3 token, $4 position.
const HOLDS_CLAIM = `location_id = $1 AND id = $2 AND claim_token = $3
  AND next_position = $4::int AND status = 'running'`

const MAY_RUN = `(NOT workflow_runs.requires_live OR EXISTS (
  SELECT 1 FROM workflows w
  WHERE w.id = workflow_runs.workflow_id AND w.location_id = workflow_runs.location_id
    AND w.status = 'live'))`

const RELEASE = 'claim_token = NULL, claim_expires_at = NULL'

/**
 * True for a run whose automation stops when they reply, read from the automation as it is now, and whose contact
 * has texted, messaged or called since the run started. Both times are the database's own. An email reply can't be
 * seen: no email comes in to OpenLevel yet. A step whose send was already saved is left to be written down first,
 * because that text or email may have gone out.
 */
const REPLIED = `(EXISTS (
    SELECT 1 FROM workflows w WHERE w.id = workflow_runs.workflow_id AND w.location_id = workflow_runs.location_id
      AND w.trigger_config->'stopOnReply' = 'true'::jsonb)
  AND (EXISTS (
    SELECT 1 FROM messages m WHERE m.location_id = workflow_runs.location_id AND m.contact_id = workflow_runs.contact_id
      AND m.direction = 'inbound' AND m.created_at > workflow_runs.started_at)
    OR EXISTS (
    SELECT 1 FROM calls k WHERE k.location_id = workflow_runs.location_id AND k.contact_id = workflow_runs.contact_id
      AND k.direction = 'inbound' AND k.created_at > workflow_runs.started_at))
  AND NOT EXISTS (
    SELECT 1 FROM automation_sends s WHERE s.location_id = workflow_runs.location_id AND s.run_id = workflow_runs.id
      AND s.position = workflow_runs.next_position))`

/** Ends a run early and says why, on the step it had reached. `reason` is the SQL parameter holding the words. */
const stopSet = (reason: string) => `status = 'stopped', finished_at = now(), ${RELEASE}, resume_at = NULL,
  steps = steps || jsonb_build_array(jsonb_build_object(
    'position', COALESCE(next_position, 0), 'type', COALESCE(action_snapshot->next_position->>'type', 'finish'),
    'status', 'skipped', 'detail', ${reason}::text))`

const THEY_REPLIED = 'Stopped: they replied'

/**
 * True for a run whose automation names an exit tag (trigger_config.stopOnTag) and whose contact now carries it, so a
 * series ends for someone who has moved on, for example a buyer leaving a welcome series. Any letter case counts. Like
 * a reply, a step whose send was already saved is left to be written down first.
 */
const TAGGED_OUT = `(EXISTS (
    SELECT 1 FROM workflows w JOIN contacts c ON c.id = workflow_runs.contact_id AND c.location_id = workflow_runs.location_id
     WHERE w.id = workflow_runs.workflow_id AND w.location_id = workflow_runs.location_id
       AND jsonb_typeof(w.trigger_config->'stopOnTag') = 'string' AND w.trigger_config->>'stopOnTag' <> ''
       AND lower(w.trigger_config->>'stopOnTag') = ANY (SELECT lower(t) FROM unnest(c.tags) AS t))
  AND NOT EXISTS (
    SELECT 1 FROM automation_sends s WHERE s.location_id = workflow_runs.location_id AND s.run_id = workflow_runs.id
      AND s.position = workflow_runs.next_position))`

const LEFT_SERIES = 'Stopped: they left this series'

/** End every waiting run whose contact has replied, in any location, so nobody sits in "Waiting" for days after
 *  answering. A run that is running is left to its worker, which checks before each step. */
export async function stopRepliedRuns(db: Database): Promise<void> {
  await db.query(
    `UPDATE workflow_runs SET ${stopSet('$1')} WHERE next_position IS NOT NULL AND status = 'waiting' AND ${REPLIED}`,
    [THEY_REPLIED],
  )
  await db.query(
    `UPDATE workflow_runs SET ${stopSet('$1')} WHERE next_position IS NOT NULL AND status = 'waiting' AND ${TAGGED_OUT}`,
    [LEFT_SERIES],
  )
}

/**
 * Take over the run that has been due longest, in any location: a wait or retry
 * whose time has come, or a run whose worker stopped renewing its claim. Runs of
 * a paused workflow are left alone. This is the one query that isn't tied to a
 * location; everything done with the run afterwards uses the run's own location.
 */
export async function claimDueRun(
  db: Database,
  opts: { now: Date; token: string; claimExpiresAt: Date },
): Promise<ClaimedRun | undefined> {
  const rows = await db.query<
    WorkflowRun & { action_snapshot: RunAction[]; next_position: number; attempts: number }
  >(
    `UPDATE workflow_runs
     SET status = 'running', claim_token = $2, claim_expires_at = $3::timestamptz,
         attempts = attempts + 1, resume_at = NULL
     WHERE id = (
       SELECT r.id FROM workflow_runs r
       JOIN workflows w ON w.id = r.workflow_id AND w.location_id = r.location_id
       WHERE r.next_position IS NOT NULL
         AND ((r.status = 'waiting' AND r.resume_at <= $1::timestamptz)
           OR (r.status = 'running' AND r.claim_expires_at <= $1::timestamptz))
         AND (NOT r.requires_live OR w.status = 'live')
       ORDER BY COALESCE(r.resume_at, r.claim_expires_at)
       LIMIT 1
       FOR UPDATE OF r SKIP LOCKED
     )
     RETURNING ${RUN_COLUMNS}, action_snapshot, next_position, attempts`,
    [opts.now.toISOString(), opts.token, opts.claimExpiresAt.toISOString()],
  )
  const row = rows[0]
  if (!row) return undefined
  const { action_snapshot: actions, next_position: position, attempts, ...run } = row
  return { run, actions, position, attempts }
}

export class WorkflowRunsRepo extends LocationScopedRepo {
  /** Start a run already claimed by the caller. Returns undefined when this event
   *  has already started this workflow. */
  async create(input: WorkflowRunInput): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `INSERT INTO workflow_runs
         (id, location_id, workflow_id, contact_id, trigger_type, action_snapshot,
          requires_live, event_key, claim_token, claim_expires_at, added_by, next_position, attempts)
       VALUES ($2,$1,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::timestamptz,$11,0,1)
       ON CONFLICT (location_id, workflow_id, event_key) WHERE event_key IS NOT NULL DO NOTHING
       RETURNING ${RUN_COLUMNS}`,
      [
        nanoid(),
        input.workflowId,
        input.contactId,
        input.triggerType,
        JSON.stringify(input.actions),
        input.requiresLive,
        input.eventKey,
        input.token,
        input.claimExpiresAt.toISOString(),
        input.addedBy ?? null,
      ],
    )
    return rows[0]
  }

  async getByEvent(workflowId: string, eventKey: string): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedSelect<WorkflowRun>(
      `SELECT ${RUN_COLUMNS} FROM workflow_runs WHERE workflow_id=$2 AND event_key=$3`,
      [workflowId, eventKey],
    )
    return rows[0]
  }

  /**
   * Record a step, make its change and move to the next step in ONE statement, so
   * a crash can't leave the change made but unrecorded (and then repeat it). It
   * also renews the claim. Returns undefined, with nothing changed, when the
   * claim was lost or the workflow was paused.
   */
  async advance(
    claim: RunClaim,
    step: WorkflowRunStep,
    effect: StepEffect | null,
    claimExpiresAt: Date,
  ): Promise<WorkflowRun | undefined> {
    const params: unknown[] = [
      ...this.claimParams(claim),
      JSON.stringify([step]),
      claimExpiresAt.toISOString(),
    ]
    let effectSql = ''
    if (effect?.kind === 'add_tag') {
      params.push(effect.tag, effect.contactId)
      effectSql = `, effect AS (
        UPDATE contacts
        SET tags = CASE WHEN $7::text = ANY(tags) THEN tags ELSE array_append(tags, $7::text) END,
            updated_at = now()
        WHERE location_id = $1 AND id = $8 AND EXISTS (SELECT 1 FROM advanced))`
    } else if (effect?.kind === 'remove_tag') {
      // Only touches a contact in this location that still has the tag.
      params.push(effect.tag, effect.contactId)
      effectSql = `, effect AS (
        UPDATE contacts
        SET tags = array_remove(tags, $7::text), updated_at = now()
        WHERE location_id = $1 AND id = $8 AND $7::text = ANY(tags) AND EXISTS (SELECT 1 FROM advanced))`
    } else if (effect?.kind === 'move_deal') {
      // Only an open deal in this location, into a stage of its own pipeline that it is not
      // already in. The move is kept in the deal's history like any other, marked as made by
      // an automation. Writing it here, not through the deals route, starts no automation.
      params.push(effect.stageId, effect.dealId, nanoid())
      effectSql = `, moved AS (
        UPDATE opportunities o SET stage_id = $7::text, updated_at = now()
        WHERE o.location_id = $1 AND o.id = $8::text AND o.status = 'open' AND o.stage_id IS DISTINCT FROM $7::text
          AND EXISTS (SELECT 1 FROM pipeline_stages s
                      WHERE s.id = $7::text AND s.location_id = $1 AND s.pipeline_id = o.pipeline_id)
          AND EXISTS (SELECT 1 FROM advanced)
        RETURNING o.id
      ), effect AS (
        INSERT INTO opportunity_stage_moves (id, location_id, opportunity_id, stage_id, source)
        SELECT $9::text, $1::text, id, $7::text, 'automation' FROM moved)`
    } else if (effect?.kind === 'assign_owner') {
      // Only a contact in this location, only to a person with access to this location at
      // this moment, and only if that person is not already the owner.
      params.push(effect.operatorId, effect.contactId)
      effectSql = `, effect AS (
        UPDATE contacts SET owner_id = $7::text, updated_at = now()
        WHERE location_id = $1 AND id = $8::text AND owner_id IS DISTINCT FROM $7::text
          AND EXISTS (SELECT 1 FROM operator_locations ol WHERE ol.operator_id = $7::text AND ol.location_id = $1)
          AND EXISTS (SELECT 1 FROM advanced))`
    } else if (effect?.kind === 'log_activity') {
      params.push(nanoid(), effect.contactId, JSON.stringify(effect.payload))
      effectSql = `, effect AS (
        INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, payload, actor_type, actor_id)
        SELECT $7::text, $1::text, $8::text, 'automation_action', 'workflows', $9::jsonb, 'automation', a.workflow_id
        FROM advanced a)`
    } else if (effect?.kind === 'create_task') {
      // An open task for the run's contact, only if that contact is in this location.
      // It goes in with the step, so a crash or a lost claim can't make it twice.
      params.push(nanoid(), effect.contactId, effect.title, effect.dueAt)
      effectSql = `, effect AS (
        INSERT INTO contact_tasks (id, location_id, contact_id, title, due_at)
        SELECT $7::text, $1::text, c.id, $9::text, $10::timestamptz
        FROM contacts c
        WHERE c.location_id = $1 AND c.id = $8 AND EXISTS (SELECT 1 FROM advanced))`
    }
    const rows = await this.scopedWrite<WorkflowRun>(
      `WITH advanced AS (
         UPDATE workflow_runs
         SET steps = steps || $5::jsonb, next_position = next_position + 1,
             attempts = 1, claim_expires_at = $6::timestamptz
         WHERE ${HOLDS_CLAIM} AND ${MAY_RUN}
         RETURNING ${RUN_COLUMNS}
       )${effectSql}
       SELECT ${RUN_COLUMNS} FROM advanced`,
      params,
    )
    return rows[0]
  }

  /**
   * Save a text or email as 'sending' before its one provider call (workflows/automation-send/CONTEXT.md).
   * Saved only while this worker holds the run at this step and the workflow may still run, and never to an
   * address that is opted out: a text if any of the contact's numbers is, an email if that address is.
   * Returns undefined when nothing was saved: the claim was lost, the workflow was paused, the address opted
   * out, they replied to an automation that stops then, or this step already has a send (read it with getSend).
   */
  async claimSend(claim: RunClaim, send: NewAutomationSend): Promise<AutomationSend | undefined> {
    const rows = await this.scopedWrite<AutomationSend>(
      `INSERT INTO automation_sends (id, location_id, run_id, position, contact_id, channel, address, subject, body)
       SELECT $5::text, $1::text, $2::text, $4::int, $6::text, $7::text, $8::text, $9::text, $10::text
        WHERE EXISTS (SELECT 1 FROM workflow_runs WHERE ${HOLDS_CLAIM} AND ${MAY_RUN} AND NOT ${REPLIED})
          AND NOT EXISTS (
            SELECT 1 FROM opt_outs o
             WHERE o.location_id = $1 AND o.channel = $7::text
               AND (o.address = $11::text
                    OR ($7::text = 'sms' AND o.address = ANY(
                          SELECT unnest(c.phones) FROM contacts c WHERE c.location_id = $1 AND c.id = $6::text))))
       ON CONFLICT (location_id, run_id, position) DO NOTHING
       RETURNING ${SEND_COLUMNS}`,
      [
        ...this.claimParams(claim),
        send.id,
        send.contactId,
        send.channel,
        send.address,
        send.subject,
        send.body,
        send.optOutKey,
      ],
    )
    return rows[0]
  }

  /** The send saved for this run's step, if any. */
  async getSend(runId: string, position: number): Promise<AutomationSend | undefined> {
    const rows = await this.scopedSelect<AutomationSend>(
      `SELECT ${SEND_COLUMNS} FROM automation_sends WHERE run_id = $2 AND position = $3`,
      [runId, position],
    )
    return rows[0]
  }

  /** Record what the provider said. Only a send still marked 'sending' changes, so a result is never overwritten. */
  async finishSend(
    id: string,
    result: { status: 'sent' | 'failed' | 'uncertain'; detail?: string | null; providerId?: string | null },
  ): Promise<AutomationSend | undefined> {
    const rows = await this.scopedWrite<AutomationSend>(
      `UPDATE automation_sends SET status = $3, detail = $4, provider_id = $5, updated_at = now()
        WHERE location_id = $1 AND id = $2 AND status = 'sending'
       RETURNING ${SEND_COLUMNS}`,
      [id, result.status, result.detail ?? null, result.providerId ?? null],
    )
    return rows[0]
  }

  /** Record a wait and let go of the run until `resumeAt`. Same checks as advance. */
  async startWait(
    claim: RunClaim,
    step: WorkflowRunStep,
    resumeAt: Date,
  ): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs
       SET steps = steps || $5::jsonb, next_position = next_position + 1,
           status = 'waiting', resume_at = $6::timestamptz, attempts = 0, ${RELEASE}
       WHERE ${HOLDS_CLAIM} AND ${MAY_RUN}
       RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), JSON.stringify([step]), resumeAt.toISOString()],
    )
    return rows[0]
  }

  /** Let go of a run whose workflow was paused, without using up an attempt. It
   *  is due right away, but can't be claimed until the workflow is live again. */
  async hold(claim: RunClaim, now: Date): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs
       SET status = 'waiting', resume_at = $5::timestamptz,
           attempts = GREATEST(attempts - 1, 0), ${RELEASE}
       WHERE ${HOLDS_CLAIM}
       RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), now.toISOString()],
    )
    return rows[0]
  }

  /** Let go of a run after an error, to try the same step again at `resumeAt`. */
  async retryAt(claim: RunClaim, resumeAt: Date): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs
       SET status = 'waiting', resume_at = $5::timestamptz, ${RELEASE}
       WHERE ${HOLDS_CLAIM}
       RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), resumeAt.toISOString()],
    )
    return rows[0]
  }

  async complete(claim: RunClaim): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs SET status = 'completed', finished_at = now(), ${RELEASE}
       WHERE ${HOLDS_CLAIM}
       RETURNING ${RUN_COLUMNS}`,
      this.claimParams(claim),
    )
    return rows[0]
  }

  /** End a run as failed and record the step it stopped on. */
  async fail(claim: RunClaim, step: WorkflowRunStep): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs
       SET steps = steps || $5::jsonb, status = 'failed', finished_at = now(), ${RELEASE}
       WHERE ${HOLDS_CLAIM}
       RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), JSON.stringify([step])],
    )
    return rows[0]
  }

  /** End the run if they have replied to an automation that stops then. Returns undefined when it goes on. */
  async stopIfReplied(claim: RunClaim): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs SET ${stopSet('$5')} WHERE ${HOLDS_CLAIM} AND ${REPLIED} RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), THEY_REPLIED],
    )
    return rows[0]
  }

  /** The same check for the exit tag, asked fresh before every step. */
  async stopIfTaggedOut(claim: RunClaim): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs SET ${stopSet('$5')} WHERE ${HOLDS_CLAIM} AND ${TAGGED_OUT} RETURNING ${RUN_COLUMNS}`,
      [...this.claimParams(claim), LEFT_SERIES],
    )
    return rows[0]
  }

  /** Take someone out by hand. The run ends for good: a worker in the middle of a step can save nothing more, though
   *  a text or email already handed to the provider still goes. Returns undefined when it had already ended. */
  async stopByHand(workflowId: string, runId: string, by: string): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedWrite<WorkflowRun>(
      `UPDATE workflow_runs SET ${stopSet('$4')}
        WHERE location_id = $1 AND workflow_id = $2 AND id = $3 AND status IN ('running', 'waiting')
       RETURNING ${RUN_COLUMNS}`,
      [workflowId, runId, `Stopped by ${by}`],
    )
    return rows[0]
  }

  /** Everyone in this automation now, newest first. */
  activeInWorkflow(workflowId: string): Promise<ActiveRun[]> {
    return this.active('r.workflow_id = $2', workflowId)
  }

  /** Every automation this contact is in now, newest first. */
  activeForContact(contactId: string): Promise<ActiveRun[]> {
    return this.active('r.contact_id = $2', contactId)
  }

  private active(where: string, id: string): Promise<ActiveRun[]> {
    // scopedSelect's own filter would be ambiguous across these tables, so the location is written out below.
    return this.db.query<ActiveRun>(
      `SELECT r.id, r.workflow_id, w.name AS workflow_name, r.contact_id, c.name AS contact_name, r.status,
              r.started_at, r.resume_at, (r.requires_live AND w.status <> 'live') AS paused, o.name AS added_by_name
         FROM workflow_runs r
         JOIN workflows w ON w.id = r.workflow_id AND w.location_id = r.location_id
         LEFT JOIN contacts c ON c.id = r.contact_id AND c.location_id = r.location_id
         LEFT JOIN operators o ON o.id = r.added_by
        WHERE r.location_id = $1 AND ${where} AND r.status IN ('running', 'waiting') AND r.next_position IS NOT NULL
        ORDER BY r.started_at DESC LIMIT 200`,
      [this.locationId, id],
    )
  }

  /** The run this contact is on in this automation, or else the last one they had. */
  async lastForContact(workflowId: string, contactId: string): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedSelect<WorkflowRun>(
      `SELECT ${RUN_COLUMNS} FROM workflow_runs WHERE workflow_id = $2 AND contact_id = $3
        ORDER BY (status IN ('running', 'waiting')) DESC, started_at DESC, id DESC LIMIT 1`,
      [workflowId, contactId],
    )
    return rows[0]
  }

  listByWorkflow(workflowId: string, limit = 20): Promise<WorkflowRun[]> {
    return this.scopedSelect<WorkflowRun>(
      `SELECT ${RUN_COLUMNS} FROM workflow_runs WHERE workflow_id=$2 ORDER BY started_at DESC LIMIT $3`,
      [workflowId, limit],
    )
  }

  async get(id: string): Promise<WorkflowRun | undefined> {
    const rows = await this.scopedSelect<WorkflowRun>(
      `SELECT ${RUN_COLUMNS} FROM workflow_runs WHERE id=$2`,
      [id],
    )
    return rows[0]
  }

  /** $2 to $4 of HOLDS_CLAIM; scopedWrite supplies $1. */
  private claimParams(claim: RunClaim): unknown[] {
    return [claim.runId, claim.token, claim.position]
  }
}

import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

export interface ContactTask {
  id: string
  location_id: string
  contact_id: string
  title: string
  body: string | null
  due_at: string | null
  /** NULL means open; a timestamp means done. */
  completed_at: string | null
  /** The person on this location's team who owns it, or null for nobody. */
  assignee: string | null
  priority: TaskPriority
  /** How often it comes back once done (workflows/task-repeat/CONTEXT.md). */
  repeat: TaskRepeat
  /** The task this one was made from when that one was marked done, or null. */
  repeated_from: string | null
  created_at: string
  updated_at: string
}

/** A task plus the name of the contact it hangs off, for the cross-contact worklist. */
export interface ContactTaskWithContact extends ContactTask {
  contact_name: string | null
}

export type TaskPriority = 'low' | 'normal' | 'high'
export type TaskRepeat = 'none' | 'daily' | 'weekly' | 'monthly'

export interface ContactTaskInput {
  contactId: string
  title: string
  body?: string | null
  dueAt?: string | null
}

/**
 * Patch a task's editable fields. Omitted keys are left untouched. `completed`
 * is a toggle, not a stored column: true stamps completed_at=now() unless the task
 * is already done (then it keeps the first time it was done), false clears
 * it back to NULL (re-opening the task).
 */
export interface ContactTaskPatch {
  title?: string
  body?: string | null
  dueAt?: string | null
  completed?: boolean
  /** Someone on this location's team, or null for nobody. Anyone else saves nothing. */
  assigneeId?: string | null
  priority?: TaskPriority
  repeat?: TaskRepeat
}

/**
 * Operator to-dos attached to a contact (the GHL "Tasks" panel + global worklist).
 * Both lists share an ordering: open tasks float above done ones; within that, the
 * soonest due comes first and undated tasks sink to the bottom, newest as a tiebreak.
 */
export class ContactTasksRepo extends LocationScopedRepo {
  /** All tasks for one contact, open-first. */
  listByContact(contactId: string): Promise<ContactTask[]> {
    return this.scopedSelect<ContactTask>(
      `SELECT * FROM contact_tasks WHERE contact_id=$2
       ORDER BY (completed_at IS NOT NULL), due_at ASC NULLS LAST, created_at DESC`,
      [contactId],
    )
  }

  /**
   * Every task in the location with its contact name attached, open-first. Uses a
   * JOIN, so it goes through db.query directly (the base-repo escape hatch) while
   * still filtering on this.locationId as $1.
   */
  listForLocation(): Promise<ContactTaskWithContact[]> {
    return this.db.query<ContactTaskWithContact>(
      `SELECT t.*, c.name AS contact_name
         FROM contact_tasks t
         JOIN contacts c ON c.id = t.contact_id
        WHERE t.location_id = $1
        ORDER BY (t.completed_at IS NOT NULL), t.due_at ASC NULLS LAST, t.created_at DESC`,
      [this.locationId],
    )
  }

  async create(input: ContactTaskInput): Promise<ContactTask> {
    const id = nanoid()
    const rows = await this.scopedWrite<ContactTask>(
      `INSERT INTO contact_tasks (id, location_id, contact_id, title, body, due_at)
       VALUES ($2,$1,$3,$4,$5,$6) RETURNING *`,
      [id, input.contactId, input.title, input.body ?? null, input.dueAt ?? null],
    )
    return rows[0]!
  }

  /**
   * A task a person makes, with an owner and a priority (workflows/task-owner/CONTEXT.md). Saved only when the
   * contact is in this location and the owner (if any) is on its team, checked in the same statement.
   * undefined = nothing saved.
   */
  async createByPerson(
    input: ContactTaskInput & { assigneeId?: string | null; priority?: TaskPriority; repeat?: TaskRepeat },
  ): Promise<ContactTask | undefined> {
    const rows = await this.scopedWrite<ContactTask>(
      `INSERT INTO contact_tasks (id, location_id, contact_id, title, body, due_at, assignee, priority, repeat)
       SELECT $2, $1, $3, $4, $5, $6, $7::text, $8, $9
        WHERE EXISTS (SELECT 1 FROM contacts WHERE location_id = $1 AND id = $3)
          AND ($7::text IS NULL OR EXISTS (
                SELECT 1 FROM operator_locations ol WHERE ol.operator_id = $7::text AND ol.location_id = $1))
       RETURNING *`,
      [nanoid(), input.contactId, input.title, input.body ?? null, input.dueAt ?? null, input.assigneeId ?? null, input.priority ?? 'normal', input.repeat ?? 'none'],
    )
    return rows[0]
  }

  /**
   * After a repeating task is marked done, make the next one: the same title, details, owner, priority and repeat,
   * due one repeat after the old due date (or after it was done, with no due date). Made once per task: the unique
   * index on repeated_from turns a second try into nothing. undefined = nothing made.
   * Contract: workflows/task-repeat/CONTEXT.md
   */
  async repeatNext(contactId: string, id: string): Promise<ContactTask | undefined> {
    const rows = await this.scopedWrite<ContactTask>(
      `INSERT INTO contact_tasks (id, location_id, contact_id, title, body, due_at, assignee, priority, repeat, repeated_from)
       SELECT $2, location_id, contact_id, title, body,
              COALESCE(due_at, completed_at) + CASE repeat WHEN 'daily' THEN interval '1 day'
                                                           WHEN 'weekly' THEN interval '7 days'
                                                           ELSE interval '1 month' END,
              assignee, priority, repeat, id
         FROM contact_tasks
        WHERE location_id = $1 AND contact_id = $3 AND id = $4 AND repeat <> 'none' AND completed_at IS NOT NULL
       ON CONFLICT (repeated_from) WHERE repeated_from IS NOT NULL DO NOTHING
       RETURNING *`,
      [nanoid(), contactId, id],
    )
    return rows[0]
  }

  /**
   * Patch title/body/due_at and/or toggle completion, bumping updated_at. Bound
   * columns are numbered from $2 ($1 is the location); the `completed` toggle is
   * written as a SQL literal (now() / NULL), so it consumes no param. contact_id
   * then id are pinned last — scoping to contact_id (not just id) means a task can
   * only be edited through the contact it actually belongs to, so reaching it via
   * another contact's URL 404s. Returns undefined when nothing was provided (no
   * query issued).
   */
  async update(
    contactId: string,
    id: string,
    patch: ContactTaskPatch,
  ): Promise<ContactTask | undefined> {
    const sets: string[] = []
    const extra: unknown[] = []
    const push = (col: string, value: unknown) => {
      extra.push(value)
      sets.push(`${col}=$${extra.length + 1}`) // +1 because $1 is the location
    }
    if (patch.title !== undefined) push('title', patch.title)
    if (patch.body !== undefined) push('body', patch.body)
    if (patch.dueAt !== undefined) push('due_at', patch.dueAt)
    if (patch.priority !== undefined) push('priority', patch.priority)
    if (patch.repeat !== undefined) push('repeat', patch.repeat)
    // The owner must be on this location's team, checked in the same statement (workflows/task-owner).
    let ownerCheck = ''
    if (patch.assigneeId !== undefined) {
      push('assignee', patch.assigneeId)
      const n = extra.length + 1
      ownerCheck = ` AND ($${n}::text IS NULL OR EXISTS (SELECT 1 FROM operator_locations ol WHERE ol.operator_id = $${n}::text AND ol.location_id = $1))`
    }
    if (patch.completed !== undefined) {
      // Marking a done task done again keeps the first time it was done.
      sets.push(patch.completed ? 'completed_at=COALESCE(completed_at, now())' : 'completed_at=NULL')
    }
    if (sets.length === 0) return undefined
    sets.push('updated_at=now()')

    extra.push(contactId)
    const contactParam = extra.length + 1
    extra.push(id)
    const idParam = extra.length + 1
    const rows = await this.scopedWrite<ContactTask>(
      `UPDATE contact_tasks SET ${sets.join(', ')} WHERE location_id=$1 AND contact_id=$${contactParam} AND id=$${idParam}${ownerCheck} RETURNING *`,
      extra,
    )
    return rows[0]
  }

  /** Delete one task, scoped to location + contact + id — a task can only be
   *  deleted through the contact it belongs to. Returns true if a row was removed. */
  async remove(contactId: string, id: string): Promise<boolean> {
    const rows = await this.scopedWrite<{ id: string }>(
      'DELETE FROM contact_tasks WHERE location_id=$1 AND contact_id=$2 AND id=$3 RETURNING id',
      [contactId, id],
    )
    return rows.length > 0
  }
}

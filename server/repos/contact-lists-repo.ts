import { nanoid } from 'nanoid'
import { compileListFilter, type ListFilter, readListFilter } from '../lib/contact-list-filter'
import { LocationScopedRepo } from './base-repo'
import type { Contact } from './contacts-repo'

/** A saved list as stored. `filter` is raw JSON until read through readListFilter. */
export interface ContactListRow {
  id: string
  location_id: string
  name: string
  filter: unknown
  created_by: string | null
  created_at: string
  updated_at: string
}

/** Who still uses a list: draft campaigns and automations (draft or live) that name it. */
export interface ListUsers {
  campaigns: { id: string; name: string }[]
  workflows: { id: string; name: string }[]
}

/** The members of a list, or why there are none. Never "everyone" on a problem. */
export type ListMembers =
  | { ok: true; list: ContactListRow; contacts: Contact[] }
  | { ok: false; reason: string }

export const LIST_GONE = 'That saved list no longer exists.'
export const LIST_BROKEN = 'That saved list has a condition this version cannot read, so it matches no one.'

/**
 * Saved contact lists (workflows/contact-lists/CONTEXT.md). Every query is pinned to this
 * location: scopedSelect/scopedWrite pass it as $1, and the member query and every subquery of
 * the compiled filter filter on it too.
 */
export class ContactListsRepo extends LocationScopedRepo {
  list(): Promise<ContactListRow[]> {
    return this.scopedSelect<ContactListRow>('SELECT * FROM contact_lists ORDER BY lower(name)')
  }

  async get(id: string): Promise<ContactListRow | undefined> {
    return (await this.scopedSelect<ContactListRow>('SELECT * FROM contact_lists WHERE id=$2', [id]))[0]
  }

  /** Saves a new list. Returns null when this location already has a list by that name. */
  async create(input: { name: string; filter: ListFilter; createdBy: string | null }): Promise<ContactListRow | null> {
    const rows = await this.scopedWrite<ContactListRow>(
      `INSERT INTO contact_lists (id, location_id, name, filter, created_by)
       VALUES ($2, $1, $3, $4::jsonb, $5)
       ON CONFLICT (location_id, lower(name)) DO NOTHING
       RETURNING *`,
      [nanoid(), input.name, JSON.stringify(input.filter), input.createdBy],
    )
    return rows[0] ?? null
  }

  /** Renames or refilters a list. undefined = not found; 'name_taken' = another list has the name. */
  async update(id: string, patch: { name?: string; filter?: ListFilter }): Promise<ContactListRow | undefined | 'name_taken'> {
    if (patch.name !== undefined) {
      const clash = await this.scopedSelect<{ id: string }>(
        'SELECT id FROM contact_lists WHERE lower(name) = lower($2) AND id <> $3',
        [patch.name, id],
      )
      if (clash.length) return 'name_taken'
    }
    const rows = await this.scopedWrite<ContactListRow>(
      `UPDATE contact_lists
          SET name = COALESCE($3, name),
              filter = COALESCE($4::jsonb, filter),
              updated_at = now()
        WHERE location_id = $1 AND id = $2
        RETURNING *`,
      [id, patch.name ?? null, patch.filter ? JSON.stringify(patch.filter) : null],
    )
    return rows[0]
  }

  /** Draft campaigns and automations that would lose their audience if the list went. */
  async usedBy(id: string): Promise<ListUsers> {
    const campaigns = await this.db.query<{ id: string; name: string }>(
      `SELECT id, name FROM campaigns
        WHERE location_id = $1 AND audience_list_id = $2 AND status = 'draft'
        ORDER BY name`,
      [this.locationId, id],
    )
    const workflows = await this.db.query<{ id: string; name: string }>(
      `SELECT id, name FROM workflows
        WHERE location_id = $1 AND trigger_config->>'listId' = $2
        ORDER BY name`,
      [this.locationId, id],
    )
    return { campaigns, workflows }
  }

  /**
   * Deletes a list nobody uses, in one statement, so a campaign or automation that starts using
   * it at the same moment cannot be left pointing at nothing. Returns what still uses it instead.
   */
  async delete(id: string): Promise<{ deleted: boolean; usedBy: ListUsers }> {
    const rows = await this.scopedWrite<{ id: string }>(
      `DELETE FROM contact_lists l
        WHERE l.location_id = $1 AND l.id = $2
          AND NOT EXISTS (SELECT 1 FROM campaigns c
                           WHERE c.location_id = $1 AND c.audience_list_id = $2 AND c.status = 'draft')
          AND NOT EXISTS (SELECT 1 FROM workflows w
                           WHERE w.location_id = $1 AND w.trigger_config->>'listId' = $2)
        RETURNING l.id`,
      [id],
    )
    return { deleted: rows.length > 0, usedBy: rows.length ? { campaigns: [], workflows: [] } : await this.usedBy(id) }
  }

  /** The contacts a filter matches right now, newest first. Archived contacts never match. */
  matching(filter: ListFilter, at: Date, limit: number): Promise<Contact[]> {
    const { sql, params } = compileListFilter(filter, 2, at)
    return this.db.query<Contact>(
      `SELECT c.* FROM contacts c
        WHERE c.location_id = $1 AND c.archived_at IS NULL AND ${sql}
        ORDER BY c.updated_at DESC
        LIMIT ${Math.max(0, Math.floor(limit))}`,
      [this.locationId, ...params],
    )
  }

  /** How many contacts a filter matches right now. */
  async count(filter: ListFilter, at: Date): Promise<number> {
    const { sql, params } = compileListFilter(filter, 2, at)
    const rows = await this.db.query<{ n: number | string }>(
      `SELECT count(*) AS n FROM contacts c
        WHERE c.location_id = $1 AND c.archived_at IS NULL AND ${sql}`,
      [this.locationId, ...params],
    )
    return Number(rows[0]?.n ?? 0)
  }

  /** Whether one contact is in a filter right now. */
  async includes(filter: ListFilter, contactId: string, at: Date): Promise<boolean> {
    const { sql, params } = compileListFilter(filter, 3, at)
    const rows = await this.db.query<{ id: string }>(
      `SELECT c.id FROM contacts c
        WHERE c.location_id = $1 AND c.id = $2 AND c.archived_at IS NULL AND ${sql}`,
      [this.locationId, contactId, ...params],
    )
    return rows.length > 0
  }

  /** The members of a saved list, failing closed: a missing or unreadable list has no members. */
  async members(id: string, at: Date, limit: number): Promise<ListMembers> {
    const list = await this.get(id)
    if (!list) return { ok: false, reason: LIST_GONE }
    const read = readListFilter(list.filter)
    if (!read.ok) return { ok: false, reason: LIST_BROKEN }
    return { ok: true, list, contacts: await this.matching(read.filter, at, limit) }
  }

  /** Whether a contact is in a saved list, failing closed the same way. */
  async hasMember(id: string, contactId: string, at: Date): Promise<{ ok: true; member: boolean; list: ContactListRow } | { ok: false; reason: string }> {
    const list = await this.get(id)
    if (!list) return { ok: false, reason: LIST_GONE }
    const read = readListFilter(list.filter)
    if (!read.ok) return { ok: false, reason: LIST_BROKEN }
    return { ok: true, list, member: await this.includes(read.filter, contactId, at) }
  }
}

import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'

export type BulkChange =
  | { action: 'tag' | 'untag'; tag: string }
  | { action: 'owner'; ownerId: string | null }
  | { action: 'archive' | 'restore' }

export interface BulkResult {
  /** The contacts that are different now. For a tag, `addId` names the row that recorded it. */
  changed: { id: string; addId: string }[]
  unchanged: number
  missing: number
}

/** `due` picks the contacts that need the change and `write` makes it. $3 is the tag or the owner. */
const CHANGES: Record<BulkChange['action'], { due: string; write: string }> = {
  tag: {
    due: `NOT ($3::text = ANY(COALESCE(tags, '{}')))`,
    write: `tags = array_append(COALESCE(c.tags, '{}'), $3::text)`,
  },
  untag: { due: `$3::text = ANY(COALESCE(tags, '{}'))`, write: 'tags = array_remove(c.tags, $3::text)' },
  owner: { due: 'owner_id IS DISTINCT FROM $3::text', write: 'owner_id = $3::text' },
  archive: { due: 'archived_at IS NULL', write: 'archived_at = now()' },
  restore: { due: 'archived_at IS NOT NULL', write: 'archived_at = NULL' },
}

/** One change to many contacts. One statement, so it happens to all of them or to none. */
export class ContactBulkRepo extends LocationScopedRepo {
  async change(contactIds: string[], change: BulkChange): Promise<BulkResult> {
    const ids = [...new Set(contactIds)]
    const { due, write } = CHANGES[change.action]
    const value = 'tag' in change ? change.tag : 'ownerId' in change ? change.ownerId : null
    const rows = await this.db.query<{ id: string; add_id: string; changed: boolean }>(
      `WITH picked AS (
         SELECT * FROM unnest($2::text[], $4::text[]) AS p(id, add_id)
       ), found AS (
         SELECT id, (${due}) AS due FROM contacts
          WHERE location_id = $1 AND id = ANY($2::text[]) AND merged_into IS NULL
          FOR UPDATE
       ), changed AS (
         UPDATE contacts c SET ${write}, updated_at = now()
           FROM found f WHERE c.location_id = $1 AND c.id = f.id AND f.due
         RETURNING c.id
       ), logged AS (
         INSERT INTO contact_tag_adds (id, location_id, contact_id, tag, source)
         SELECT p.add_id, $1::text, ch.id, $3::text, 'manual'
           FROM changed ch JOIN picked p ON p.id = ch.id WHERE $5::boolean
       )
       SELECT f.id, p.add_id, ch.id IS NOT NULL AS changed
         FROM found f JOIN picked p ON p.id = f.id LEFT JOIN changed ch ON ch.id = f.id`,
      [this.locationId, ids, value, ids.map(() => nanoid()), change.action === 'tag'],
    )
    const changed = rows.filter((r) => r.changed).map((r) => ({ id: r.id, addId: r.add_id }))
    return { changed, unchanged: rows.length - changed.length, missing: ids.length - rows.length }
  }
}

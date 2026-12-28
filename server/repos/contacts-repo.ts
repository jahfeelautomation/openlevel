import { nanoid } from 'nanoid'
import { LocationScopedRepo } from './base-repo'
import { matchKey, normalizePhone, normalizeEmail } from '../lib/contact-match'
import { isUniqueViolation } from '../lib/db-errors'

export interface Contact {
  id: string
  location_id: string
  name: string | null
  first_name: string | null
  last_name: string | null
  phones: string[]
  emails: string[]
  tags: string[]
  custom_fields: Record<string, unknown>
  source: string | null
  external_ids: Record<string, unknown>
  match_key: string | null
  /** The contact this one was merged into. Null for every contact still in use. */
  merged_into?: string | null
  /** The contact who sent this one. Null when nobody is recorded. */
  referred_by?: string | null
  created_at: string
  updated_at: string
  /** Soft-delete stamp: null = live (in the book); a timestamp = archived
   *  (hidden, restorable). Set by archive(), cleared by restore(). */
  archived_at: string | null
  /** US state (2-letter code) the contact is in. Pins which legal texting
   *  window the gateway enforces (8am-9pm in THAT state's timezone). null =
   *  not set, which the gateway blocks as unknown_state. Set by setState(). */
  state: string | null
  /** The person on this location's team who looks after the contact. null = no
   *  owner. Set only by setOwner(), which refuses anyone without access here. */
  owner_id: string | null
}

export interface ContactInput {
  name?: string
  phone?: string
  email?: string
  externalIds?: Record<string, unknown>
}

/** What a person changed in the edit form. A missing key is left alone; null clears it. Phone and email are
 *  already normalized the way a customer text would save them. */
export interface DetailsEdit {
  name?: string | null
  phone?: string | null
  email?: string | null
}

/** The name, main phone and main email as the edit form loaded them. */
export interface DetailsSeen {
  name: string | null
  phone: string | null
  email: string | null
}

export interface DetailsChange {
  field: 'name' | 'phone' | 'email'
  from: string | null
  to: string | null
}

export type EditResult =
  | { kind: 'saved'; contact: Contact; changed: boolean }
  | { kind: 'not_found' }
  | { kind: 'empty' }
  | { kind: 'stale'; contact: Contact }
  | { kind: 'duplicate'; field: 'phone' | 'email'; other: { id: string; name: string | null; archived: boolean } }

const shown = (c: Contact): DetailsSeen => ({ name: c.name, phone: c.phones?.[0] ?? null, email: c.emails?.[0] ?? null })

/** Replace the first entry (or drop it when cleared), keeping every other saved value in order. */
const withMain = (list: string[] | null, next: string | null): string[] => {
  const rest = (list ?? []).slice(1).filter((v) => v !== next)
  return next ? [next, ...rest] : rest
}

/** Two contacts that may be one person, and what they have in common. */
export interface PossibleDuplicate {
  contacts: [Contact, Contact]
  same: ('phone' | 'email' | 'name')[]
}

/** A full name shared by more contacts than this is a placeholder, such as "Unknown Caller". */
const NAME_SHARED_BY_AT_MOST = 5

export type MergeResult = { kind: 'merged'; contact: Contact } | { kind: 'same' } | { kind: 'not_found' }

/** Every table that points at a contact. A test compares this with the real schema. */
export const LINKED_TABLES = [
  'conversations', 'messages', 'timeline_events', 'contact_notes', 'contact_tasks', 'opportunities',
  'appointments', 'campaign_recipients', 'workflow_runs', 'form_submissions', 'invoices', 'review_requests',
  'reviews', 'enrollments', 'trigger_link_clicks', 'survey_submissions', 'proposals', 'community_members',
  'affiliates', 'affiliate_clicks', 'affiliate_referrals', 'subscriptions', 'calls', 'contact_tag_adds',
  'automation_sends', 'call_follow_ups',
] as const

/** Two text[] columns joined, first come first kept, no repeats. */
const joined = (column: 'phones' | 'emails' | 'tags') => `(
  SELECT COALESCE(array_agg(d.x ORDER BY d.ord), '{}') FROM (
    SELECT u.x, min(u.ord) AS ord
      FROM unnest(COALESCE(k.${column}, '{}') || COALESCE(p.${column}, '{}')) WITH ORDINALITY u(x, ord)
     GROUP BY u.x) d)`

type Referral = { id: string; name: string | null }

/** Who sent a contact, and who that contact has sent. */
export type Referrals = { by: Referral | null; sent: Referral[] }

export class ContactsRepo extends LocationScopedRepo {
  /**
   * A person edits the contact's name, main phone or main email (workflows/contact-edit/CONTEXT.md).
   * Saves only if the contact still shows what the person saw, so nobody overwrites a change they never saw.
   * The same edit arriving twice saves once. A phone or email another contact here already has, archived
   * ones included, is refused and nothing is merged. The match key follows the new main phone or email, so
   * the next customer text from the new number finds this contact. One activity row records what changed.
   */
  async editDetails(id: string, edit: DetailsEdit, seen: DetailsSeen, operatorId: string, tries = 2): Promise<EditResult> {
    const current = await this.get(id)
    if (!current) return { kind: 'not_found' }
    const now = shown(current)
    const fields = (['name', 'phone', 'email'] as const).filter((f) => edit[f] !== undefined)
    const already = fields.every((f) => now[f] === edit[f])
    if (now.name !== seen.name || now.phone !== seen.phone || now.email !== seen.email) {
      return already ? { kind: 'saved', contact: current, changed: false } : { kind: 'stale', contact: current }
    }
    const changes: DetailsChange[] = fields
      .filter((f) => now[f] !== edit[f])
      .map((f) => ({ field: f, from: now[f], to: edit[f] ?? null }))
    if (changes.length === 0) return { kind: 'saved', contact: current, changed: false }

    const name = edit.name !== undefined ? edit.name : current.name
    const phones = edit.phone !== undefined ? withMain(current.phones, edit.phone) : current.phones ?? []
    const emails = edit.email !== undefined ? withMain(current.emails, edit.email) : current.emails ?? []
    if (!name && phones.length === 0 && emails.length === 0) return { kind: 'empty' }
    const key = matchKey(this.locationId, { phone: phones[0], email: emails[0] })
    const newPhone = edit.phone !== undefined && edit.phone !== now.phone ? edit.phone : null
    const newEmail = edit.email !== undefined && edit.email !== now.email ? edit.email : null

    const duplicate = await this.findDuplicate(id, newPhone, newEmail, key)
    if (duplicate) return duplicate

    const renamed = edit.name !== undefined && edit.name !== now.name
    let rows: Contact[]
    try {
      rows = await this.scopedWrite<Contact>(
        `WITH updated AS (
           UPDATE contacts
              SET name = $3, phones = $4::text[], emails = $5::text[], match_key = $6,
                  first_name = CASE WHEN $7::boolean THEN NULL ELSE first_name END,
                  last_name = CASE WHEN $7::boolean THEN NULL ELSE last_name END,
                  updated_at = now()
            WHERE location_id = $1 AND id = $2
              AND name IS NOT DISTINCT FROM $8
              AND phones IS NOT DISTINCT FROM $9::text[]
              AND emails IS NOT DISTINCT FROM $10::text[]
            RETURNING *
         ), logged AS (
           INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
           SELECT $11, $1, id, 'contact_edited', $12::jsonb, 'person', $13 FROM updated
         )
         SELECT * FROM updated`,
        [
          id, name, phones, emails, key, renamed,
          current.name, current.phones, current.emails,
          nanoid(), JSON.stringify({ changes }), operatorId,
        ],
      )
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      return (await this.findDuplicate(id, newPhone, newEmail, key)) ?? { kind: 'stale', contact: (await this.get(id)) ?? current }
    }
    if (rows[0]) return { kind: 'saved', contact: rows[0], changed: true }
    // Someone saved between the read and the write: decide again from what is there now.
    if (tries > 1) return this.editDetails(id, edit, seen, operatorId, tries - 1)
    const latest = await this.get(id)
    return latest ? { kind: 'stale', contact: latest } : { kind: 'not_found' }
  }

  /** Another contact here, archived ones included, that already has this phone, email or match key. */
  private async findDuplicate(
    id: string,
    phone: string | null,
    email: string | null,
    key: string | null,
  ): Promise<Extract<EditResult, { kind: 'duplicate' }> | null> {
    const rows = await this.scopedSelect<{ id: string; name: string | null; archived: boolean; by_phone: boolean; by_email: boolean }>(
      `SELECT id, name, archived_at IS NOT NULL AS archived,
              ($3::text IS NOT NULL AND $3::text = ANY(COALESCE(phones, '{}'))) AS by_phone,
              ($4::text IS NOT NULL AND $4::text = ANY(COALESCE(emails, '{}'))) AS by_email
         FROM contacts
        WHERE location_id = $1 AND id <> $2 AND merged_into IS NULL
          AND (($3::text IS NOT NULL AND $3::text = ANY(COALESCE(phones, '{}')))
            OR ($4::text IS NOT NULL AND $4::text = ANY(COALESCE(emails, '{}')))
            OR ($5::text IS NOT NULL AND match_key = $5::text))
        ORDER BY archived_at NULLS FIRST, created_at
        LIMIT 1`,
      [id, phone, email, key],
    )
    const o = rows[0]
    if (!o) return null
    const field = o.by_email && !o.by_phone ? 'email' : o.by_phone ? 'phone' : key?.includes('|email|') ? 'email' : 'phone'
    return { kind: 'duplicate', field, other: { id: o.id, name: o.name, archived: o.archived } }
  }

  /**
   * Two contacts that are one person: move everything from `fromId` to `keepId`, add the
   * phones, emails, tags and blank fields the kept one is missing, and hide the other.
   * One statement, so it all happens or none of it does. Opt-outs are kept by phone and
   * email, not by contact, so a STOP still counts after a merge.
   */
  async merge(keepId: string, fromId: string, operatorId: string): Promise<MergeResult> {
    if (keepId === fromId) return { kind: 'same' }
    // Waiting in the same automation as both people, the one person would get every message twice.
    const double = `(t.status IN ('running', 'waiting') AND EXISTS (
      SELECT 1 FROM workflow_runs k WHERE k.location_id = $1 AND k.contact_id = $2
         AND k.workflow_id = t.workflow_id AND k.status IN ('running', 'waiting')))`
    const endDouble = `,
              status = CASE WHEN ${double} THEN 'completed' ELSE t.status END,
              finished_at = CASE WHEN ${double} THEN now() ELSE t.finished_at END,
              steps = CASE WHEN ${double} THEN t.steps || jsonb_build_array(jsonb_build_object(
                'position', COALESCE(t.next_position, 0),
                'type', COALESCE(t.action_snapshot->t.next_position->>'type', 'wait'), 'status', 'skipped',
                'detail', 'Stopped: this contact was merged with one already in this automation')) ELSE t.steps END`
    const moves = LINKED_TABLES.map(
      (t) => `moved_${t} AS (
         UPDATE ${t} t SET contact_id = $2${t === 'workflow_runs' ? endDouble : ''}
          WHERE location_id = $1 AND contact_id = $3 AND EXISTS (SELECT 1 FROM pair))`,
    )
    const rows = await this.scopedWrite<Contact>(
      `WITH locked AS (
         SELECT * FROM contacts
          WHERE location_id = $1 AND id IN ($2, $3) AND merged_into IS NULL
          ORDER BY id FOR UPDATE
       ), pair AS (
         SELECT g.* FROM locked g JOIN locked k ON k.id = $2 AND k.archived_at IS NULL WHERE g.id = $3
       ), hidden AS (
         UPDATE contacts c
            SET merged_into = $2, match_key = NULL, archived_at = COALESCE(c.archived_at, now()), updated_at = now()
           FROM pair WHERE c.location_id = $1 AND c.id = pair.id
         RETURNING c.id
       ), earlier AS (
         UPDATE contacts SET merged_into = $2
          WHERE location_id = $1 AND merged_into = $3 AND EXISTS (SELECT 1 FROM pair)
       ), referred AS (
         UPDATE contacts SET referred_by = $2
          WHERE location_id = $1 AND referred_by = $3 AND id NOT IN ($2, $3)
            AND merged_into IS DISTINCT FROM $3 AND EXISTS (SELECT 1 FROM pair)
       ), ${moves.join(', ')}, logged AS (
         INSERT INTO timeline_events (id, location_id, contact_id, type, payload, actor_type, actor_id)
         SELECT $4, $1, $2, 'contact_merged',
                jsonb_build_object('from', jsonb_build_object(
                  'id', id, 'name', name, 'phones', to_jsonb(phones), 'emails', to_jsonb(emails))),
                'person', $5
           FROM pair
       )
       UPDATE contacts k
          SET name = COALESCE(k.name, p.name),
              first_name = CASE WHEN k.name IS NULL THEN COALESCE(k.first_name, p.first_name) ELSE k.first_name END,
              last_name = CASE WHEN k.name IS NULL THEN COALESCE(k.last_name, p.last_name) ELSE k.last_name END,
              phones = ${joined('phones')}, emails = ${joined('emails')}, tags = ${joined('tags')},
              custom_fields = COALESCE(k.custom_fields, '{}') || COALESCE(p.custom_fields, '{}') || (
                SELECT COALESCE(jsonb_object_agg(f.key, f.value), '{}') FROM jsonb_each(COALESCE(k.custom_fields, '{}')) f
                 WHERE f.value NOT IN ('null'::jsonb, '""'::jsonb)),
              external_ids = COALESCE(p.external_ids, '{}') || COALESCE(k.external_ids, '{}'),
              state = COALESCE(k.state, p.state), owner_id = COALESCE(k.owner_id, p.owner_id),
              referred_by = COALESCE(NULLIF(k.referred_by, $3), NULLIF(p.referred_by, $2)),
              match_key = COALESCE(k.match_key, p.match_key),
              created_at = LEAST(k.created_at, p.created_at), updated_at = now()
         FROM pair p JOIN hidden h ON h.id = p.id
        WHERE k.location_id = $1 AND k.id = $2
       RETURNING k.*`,
      [keepId, fromId, nanoid(), operatorId],
    )
    return rows[0] ? { kind: 'merged', contact: rows[0] } : { kind: 'not_found' }
  }

  /**
   * Find a contact by its location-scoped match key, or insert a new one, in one
   * atomic statement. SELECT-then-INSERT races: two inbound webhooks for the same
   * phone both miss the lookup and both insert, and the contacts_match_key unique
   * index then turns the loser into a 500. The ON CONFLICT collapses that to one
   * row - the no-op DO UPDATE makes the existing row eligible for RETURNING, so the
   * loser gets it back. The conflict arbiter is the partial index (match_key IS NOT
   * NULL), so a keyless anonymous contact (no phone/email) never conflicts and
   * always inserts fresh. The existing contact's name/phones/emails are preserved -
   * a sparser later webhook never clobbers richer earlier data.
   *
   * A contact is looked up by any phone it holds, not only the one its key was made
   * from, so a second number or a merged one still finds its person. Email is used only
   * when no phone came in: a household can share an email, so a new phone stays a new
   * contact.
   */
  async upsertByMatch(input: ContactInput, source: string): Promise<Contact> {
    return (await this.upsertByMatchReporting(input, source)).contact
  }

  /**
   * upsertByMatch, and whether this call saved a new contact. `created` is false when
   * the phone or email matched a contact already here, archived ones included, so a
   * caller can start new-contact automations only for a contact that is really new.
   */
  async upsertByMatchReporting(input: ContactInput, source: string): Promise<{ contact: Contact; created: boolean }> {
    const key = matchKey(this.locationId, input)
    const id = nanoid()
    const phones = input.phone ? [normalizePhone(input.phone)] : []
    const emails = input.email ? [normalizeEmail(input.email)] : []
    const rows = await this.db.query<Contact>(
      `WITH known AS (
         SELECT * FROM contacts
          WHERE location_id = $2 AND merged_into IS NULL
            AND (match_key = $6::text OR phones && $4::text[]
                 OR (cardinality($4::text[]) = 0 AND emails && $5::text[]))
          ORDER BY (match_key IS NOT DISTINCT FROM $6::text) DESC, archived_at NULLS FIRST, created_at
          LIMIT 1
       ), saved AS (
         INSERT INTO contacts (id, location_id, name, phones, emails, match_key, source, external_ids)
         SELECT $1::text,$2::text,$3::text,$4::text[],$5::text[],$6::text,$7::text,$8::jsonb
          WHERE NOT EXISTS (SELECT 1 FROM known)
         ON CONFLICT (location_id, match_key) WHERE match_key IS NOT NULL
         DO UPDATE SET match_key = EXCLUDED.match_key
         RETURNING *
       )
       SELECT * FROM known UNION ALL SELECT * FROM saved`,
      [id, this.locationId, input.name ?? null, phones, emails, key, source, input.externalIds ?? {}],
    )
    const contact = rows[0]!
    return { contact, created: contact.id === id }
  }

  /** Which contact each match key belongs to, found the way upsertByMatchReporting finds it. */
  async idsByMatchKey(keys: string[]): Promise<Map<string, string>> {
    const rows = await this.scopedSelect<{ key: string; id: string }>(
      `WITH live AS (
         SELECT * FROM contacts WHERE location_id = $1 AND merged_into IS NULL
       ), known AS (
         SELECT match_key AS key, id, 0 AS rank, archived_at, created_at FROM live WHERE match_key IS NOT NULL
         UNION ALL SELECT $1 || '|phone|' || unnest(phones), id, 1, archived_at, created_at FROM live
         UNION ALL SELECT $1 || '|email|' || unnest(emails), id, 1, archived_at, created_at FROM live
       )
       SELECT DISTINCT ON (key) key, id FROM known JOIN (SELECT DISTINCT unnest($2::text[]) AS key) wanted USING (key)
        ORDER BY key, rank, archived_at NULLS FIRST, created_at`,
      [keys],
    )
    return new Map(rows.map((r) => [r.key, r.id]))
  }

  list(limit = 50): Promise<Contact[]> {
    return this.scopedSelect<Contact>(
      'SELECT * FROM contacts WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT $2',
      [limit],
    )
  }

  /** A person typed details for someone already here: add the name and email if they were blank. Never for
   *  details a stranger sent in, who could put their own email on someone else's phone number. */
  async fillBlanks(contact: Contact, typed: { name?: string; email?: string }, operatorId: string): Promise<Contact> {
    const name = contact.name ? undefined : typed.name
    const email = contact.emails?.length ? undefined : (typed.email && normalizeEmail(typed.email)) || undefined
    let now = contact
    for (const edit of [{ name }, { email }]) {
      if (!Object.values(edit)[0]) continue
      const result = await this.editDetails(now.id, edit, shown(now), operatorId)
      if (result.kind === 'saved') now = result.contact
    }
    return now
  }

  /** Pairs that share a phone, an email or a full name, strongest reason first. */
  async possibleDuplicates(limit = 100): Promise<PossibleDuplicate[]> {
    const rows = await this.scopedSelect<{ a: Contact; b: Contact; same: PossibleDuplicate['same'] }>(
      `WITH live AS (
         SELECT * FROM contacts WHERE location_id = $1 AND archived_at IS NULL AND merged_into IS NULL
       ), traits AS (
         SELECT DISTINCT id, 'phone' AS trait, unnest(phones) AS value FROM live
         UNION SELECT id, 'email', unnest(emails) FROM live
         UNION SELECT id, 'name', lower(regexp_replace(trim(name), '\\s+', ' ', 'g')) FROM live WHERE trim(name) ~ '\\s'
       ), shared AS (
         SELECT trait, value FROM traits GROUP BY trait, value
         HAVING count(*) > 1 AND (trait <> 'name' OR count(*) <= $3)
       ), pairs AS (
         SELECT x.id AS a, y.id AS b,
                array_agg(DISTINCT x.trait) AS same,
                min(CASE x.trait WHEN 'phone' THEN 1 WHEN 'email' THEN 2 ELSE 3 END) AS strength
           FROM shared s
           JOIN traits x ON x.trait = s.trait AND x.value = s.value
           JOIN traits y ON y.trait = s.trait AND y.value = s.value AND x.id < y.id
          GROUP BY x.id, y.id
       )
       SELECT to_jsonb(one) AS a, to_jsonb(two) AS b, p.same
         FROM pairs p JOIN live one ON one.id = p.a JOIN live two ON two.id = p.b
        WHERE NOT EXISTS (SELECT 1 FROM contacts_kept_separate k
                           WHERE k.location_id = $1 AND k.contact_a = p.a AND k.contact_b = p.b)
        ORDER BY p.strength, GREATEST(one.updated_at, two.updated_at) DESC, p.a, p.b
        LIMIT $2`,
      [limit, NAME_SHARED_BY_AT_MOST],
    )
    return rows.map((r) => ({ contacts: [r.a, r.b], same: r.same }))
  }

  /** Two contacts someone says are different people. False when either is not in this business. */
  async keepSeparate(ids: [string, string], operatorId: string): Promise<boolean> {
    const [a, b] = [...ids].sort()
    const rows = await this.scopedWrite<{ n: number }>(
      `WITH both_here AS (
         SELECT 1 WHERE (SELECT count(*) FROM contacts WHERE location_id = $1 AND id IN ($2, $3)) = 2
       ), saved AS (
         INSERT INTO contacts_kept_separate (location_id, contact_a, contact_b, operator_id)
         SELECT $1, $2, $3, $4 FROM both_here ON CONFLICT DO NOTHING
       )
       SELECT count(*)::int AS n FROM both_here`,
      [a, b, operatorId],
    )
    return (rows[0]?.n ?? 0) > 0
  }

  /**
   * Total contacts in this location. Backs the operator assistant's list_contacts
   * tool — the headline answer to "how many leads/contacts do I have?", which the
   * search-only surface could not give. COUNT(*) returns a bigint that node-pg
   * hands back as a string, so the ::int cast keeps it a real number here and in
   * the FakeDatabase tests alike.
   */
  async count(): Promise<number> {
    const rows = await this.scopedSelect<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM contacts WHERE archived_at IS NULL',
      [],
    )
    return Number(rows[0]?.n ?? 0)
  }

  /**
   * Free-text lookup over name / phone / email, location-scoped, newest first.
   * Backs the operator assistant's search_contacts tool — it lets the agent turn
   * "book Altstatt" into a real contact id rather than guessing one. The arrays are
   * flattened to text so a single ILIKE pattern can match across all numbers/emails.
   */
  search(query: string, limit = 20): Promise<Contact[]> {
    const like = `%${query}%`
    return this.scopedSelect<Contact>(
      `SELECT * FROM contacts
         WHERE (name ILIKE $2 OR first_name ILIKE $2 OR last_name ILIKE $2
                OR array_to_string(phones, ' ') ILIKE $2
                OR array_to_string(emails, ' ') ILIKE $2)
           AND archived_at IS NULL
         ORDER BY updated_at DESC LIMIT $3`,
      [like, limit],
    )
  }

  /** Contacts carrying a given tag (pg text[] membership). Used for campaign
   *  audience segments. */
  listByTag(tag: string): Promise<Contact[]> {
    return this.scopedSelect<Contact>(
      'SELECT * FROM contacts WHERE $2 = ANY(tags) AND archived_at IS NULL ORDER BY updated_at DESC',
      [tag],
    )
  }

  async get(id: string): Promise<Contact | undefined> {
    // No archived_at filter on purpose: the detail page and the restore flow
    // must still be able to read an archived contact by id.
    const rows = await this.scopedSelect<Contact>('SELECT * FROM contacts WHERE id=$2', [id])
    return rows[0]
  }

  /**
   * Soft-delete a contact (the operator's "Delete" control). Stamps archived_at
   * so the row drops out of list/count/search/segments but is kept intact and
   * restorable — a hard delete would cascade away its notes/tasks/timeline and
   * null out its conversations/opportunities. Operator-only; the AI assistant
   * has no delete tool. Returns undefined if the id is not in this location.
   */
  async archive(id: string): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts SET archived_at = now(), updated_at = now()
        WHERE location_id = $1 AND id = $2 RETURNING *`,
      [id],
    )
    return rows[0]
  }

  /** Undo an archive — bring the contact back into the book. Mirror of archive;
   *  backs the Archived view's "Restore" control. Undefined if not in location. */
  async restore(id: string): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts SET archived_at = NULL, updated_at = now()
        WHERE location_id = $1 AND id = $2 AND merged_into IS NULL RETURNING *`,
      [id],
    )
    return rows[0]
  }

  /** The archived contacts, newest-archived first — backs the Archived view so
   *  the operator can find and restore something they removed. */
  listArchived(limit = 200): Promise<Contact[]> {
    return this.scopedSelect<Contact>(
      'SELECT * FROM contacts WHERE archived_at IS NOT NULL AND merged_into IS NULL ORDER BY archived_at DESC LIMIT $2',
      [limit],
    )
  }

  /** Append a tag, idempotently — a repeat tag is a no-op (no duplicate). */
  async addTag(contactId: string, tag: string, source = 'manual'): Promise<Contact | undefined> {
    return (await this.addTagReporting(contactId, tag, source)).contact
  }

  /**
   * Append a tag and say whether it was new. A new tag is saved as a tag add in the
   * same statement, and `addId` is that row's ID, which keys the "Tag added" trigger.
   * A tag the contact already has changes nothing and gives `addId: null`. Two adds
   * at once save one: the second finds the tag already there. `contact` is undefined
   * when the contact is not in this location.
   */
  async addTagReporting(
    contactId: string,
    tag: string,
    source: string,
  ): Promise<{ contact: Contact | undefined; addId: string | null }> {
    const addId = nanoid()
    const rows = await this.scopedWrite<Contact>(
      `WITH added AS (
         UPDATE contacts
            SET tags = array_append(COALESCE(tags, '{}'), $2::text), updated_at = now()
          WHERE location_id = $1 AND id = $3 AND NOT ($2::text = ANY(COALESCE(tags, '{}')))
          RETURNING *
       ), logged AS (
         INSERT INTO contact_tag_adds (id, location_id, contact_id, tag, source)
         SELECT $4::text, $1::text, id, $2::text, $5::text FROM added
       )
       SELECT * FROM added`,
      [tag, contactId, addId, source],
    )
    if (rows[0]) return { contact: rows[0], addId }
    return { contact: await this.get(contactId), addId: null }
  }

  /**
   * Set (or clear) the contact's US state — the per-state legal texting-hours
   * setting. Stores the 2-letter code; passing null clears it back to "not
   * set", which the gateway then refuses as unknown_state rather than guessing
   * a timezone. One statement for both (a plain column null is just state =
   * $2), mirroring archive/restore. Location-scoped; undefined if not in
   * location. The gateway is the legal authority, so this is a plain store —
   * no normalization here; legalTextWindow() normalizes on read.
   */
  async setState(id: string, state: string | null): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts SET state = $2, updated_at = now()
        WHERE location_id = $1 AND id = $3 RETURNING *`,
      [state, id],
    )
    return rows[0]
  }

  /** Set or clear the contact owner. The person must have access to this
   *  location, checked in the same statement, so the check and the write cannot
   *  drift apart. undefined = contact not in this location, or that person is not
   *  on this location's team; nothing is changed either way. */
  async setOwner(id: string, ownerId: string | null): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts SET owner_id = $2::text, updated_at = now()
        WHERE location_id = $1 AND id = $3
          AND ($2::text IS NULL OR EXISTS (
                SELECT 1 FROM operator_locations ol
                 WHERE ol.operator_id = $2::text AND ol.location_id = $1))
        RETURNING *`,
      [ownerId, id],
    )
    return rows[0]
  }

  /** Set or clear who sent this contact. The referrer must be another contact in
   *  use in this location, checked in the same statement. undefined = contact not
   *  in this location, or no such referrer; nothing is changed either way. */
  async setReferrer(id: string, referrerId: string | null): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts SET referred_by = $2::text, updated_at = now()
        WHERE location_id = $1 AND id = $3
          AND ($2::text IS NULL OR (id <> $2::text AND EXISTS (
                SELECT 1 FROM contacts r
                 WHERE r.location_id = $1 AND r.id = $2::text AND r.merged_into IS NULL)))
        RETURNING *`,
      [referrerId, id],
    )
    return rows[0]
  }

  /** Who sent this contact, and the contacts in the book this one has sent. */
  async referrals(contact: Pick<Contact, 'id' | 'referred_by'>): Promise<Referrals> {
    const rows = await this.db.query<{ id: string; name: string | null; sent: boolean }>(
      `SELECT id, name, referred_by IS NOT DISTINCT FROM $2::text AS sent FROM contacts
        WHERE location_id = $1
          AND (id = $3::text OR (referred_by = $2::text AND archived_at IS NULL AND merged_into IS NULL))
        ORDER BY created_at DESC, id`,
      [this.locationId, contact.id, contact.referred_by ?? null],
    )
    const person = ({ id, name }: { id: string; name: string | null }) => ({ id, name })
    const by = rows.find((r) => r.id === contact.referred_by)
    return { by: by ? person(by) : null, sent: rows.filter((r) => r.sent).map(person) }
  }

  /** Strip a tag from one contact, idempotently — removing an absent tag is a
   *  no-op. Mirror of addTag; backs the contact tag editor. */
  async removeTag(contactId: string, tag: string): Promise<Contact | undefined> {
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts
          SET tags = array_remove(tags, $2),
              updated_at = now()
        WHERE location_id = $1 AND id = $3 RETURNING *`,
      [tag, contactId],
    )
    return rows[0]
  }

  /**
   * Set (or clear) one custom-field value on a contact, keyed by the field's
   * stable slug. A null value removes the key from the jsonb bag entirely (no
   * empty ghost values); any other value is merged under that key. Mirrors
   * addTag/removeTag — one value at a time, location-scoped.
   */
  async setCustomField(
    contactId: string,
    key: string,
    value: unknown,
  ): Promise<Contact | undefined> {
    if (value === null) {
      const rows = await this.scopedWrite<Contact>(
        `UPDATE contacts
            SET custom_fields = custom_fields - $2,
                updated_at = now()
          WHERE location_id = $1 AND id = $3 RETURNING *`,
        [key, contactId],
      )
      return rows[0]
    }
    const rows = await this.scopedWrite<Contact>(
      `UPDATE contacts
          SET custom_fields = custom_fields || jsonb_build_object($2::text, $3::jsonb),
              updated_at = now()
        WHERE location_id = $1 AND id = $4 RETURNING *`,
      [key, JSON.stringify(value), contactId],
    )
    return rows[0]
  }
}

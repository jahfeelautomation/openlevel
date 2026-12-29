import { nanoid } from 'nanoid'
import type { FieldKind, FieldValue, SaidField } from '../lib/said-fields'
import { LocationScopedRepo } from './base-repo'
import { inCharge } from './in-charge'
import { BODY, WAS_SAID } from './said'

export interface Suggestion {
  note: string | null
  nextStep: string | null
  /** YYYY-MM-DD */
  dueOn: string | null
  quote: string | null
  /** Values for the business's own fields. */
  fields: SaidField[]
}

/** A suggested value with the field it is for, and what that field holds now. */
export interface SuggestedField extends FieldKind, SaidField { now: unknown }

export interface FollowUp {
  id: string
  contact_id: string
  contact_name: string | null
  source: 'call' | 'messages'
  call_id: string | null
  conversation_id: string | null
  direction: string
  /** When the call was, or the last message that was read. */
  called_at: string
  note: string | null
  next_step: string | null
  due_on: string | null
  /** The customer's own words behind the suggestion, checked against the call or their messages. */
  quote: string | null
  fields: SuggestedField[]
  words: string
}

/** One message to read, with its line breaks taken out so it cannot pass for two. */
export interface ReadMessage {
  direction: 'inbound' | 'outbound'
  body: string
  created_at: string
  /** The same time as saved, to the microsecond. */
  exact: string
}

export interface MessagesRead {
  conversationId: string
  messageId: string
  from: string
  to: string
}

const isEmpty = (s: Suggestion) => !s.note && !s.nextStep && !s.fields.length

/** Suggested values in the order the business keeps its fields, without a field it has deleted. */
const SUGGESTED = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object('key', d.key, 'label', d.label, 'type', d.type, 'options', d.options,
                                      'value', s->'value', 'quote', s->>'quote', 'now', c.custom_fields->d.key) ORDER BY d.position, d.created_at)
    FROM jsonb_array_elements(f.fields) s JOIN custom_fields d ON d.location_id = f.location_id AND d.key = s->>'key'
), '[]')`

/** Notes and next steps suggested from calls and messages, waiting on a person (workflows/call-follow-up/CONTEXT.md). */
export class CallFollowUpsRepo extends LocationScopedRepo {
  /** The words of an ended call that has a contact and no suggestion yet, or undefined. */
  async wordsToRead(callId: string): Promise<{ contact_id: string; words: string; called_at: string; direction: string } | undefined> {
    const [row] = await this.db.query<{ contact_id: string; words: string; called_at: string; direction: string }>(
      `SELECT k.contact_id, k.direction, k.created_at AS called_at,
              COALESCE(NULLIF(btrim(k.transcript), ''), btrim(k.summary)) AS words
         FROM calls k
        WHERE k.location_id = $1 AND k.id = $2 AND k.contact_id IS NOT NULL
          AND COALESCE(NULLIF(btrim(k.transcript), ''), NULLIF(btrim(k.summary), '')) IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM call_follow_ups f WHERE f.call_id = k.id)`,
      [this.locationId, callId],
    )
    return row
  }

  /** Saves the one suggestion a call can have. One with nothing in it is kept, so the call is not read again. */
  async save(callId: string, s: Suggestion): Promise<void> {
    await this.db.query(
      `INSERT INTO call_follow_ups (id, location_id, contact_id, call_id, note, next_step, due_on, quote, fields, status)
       SELECT $3, k.location_id, k.contact_id, k.id, $4, $5, $6, $7, $8::jsonb, $9
         FROM calls k WHERE k.location_id = $1 AND k.id = $2 AND k.contact_id IS NOT NULL
       ON CONFLICT (call_id) DO NOTHING`,
      [this.locationId, callId, nanoid(), s.note, s.nextStep, s.dueOn, s.quote, JSON.stringify(s.fields), isEmpty(s) ? 'nothing' : 'waiting'],
    )
  }

  /**
   * What was said in a conversation up to now, oldest first, or nothing when the customer has written again since
   * `messageId` or it was already read. Starts after the last suggestion a person decided, and at most a week back.
   */
  messagesToRead(conversationId: string, messageId: string): Promise<ReadMessage[]> {
    return this.db.query<ReadMessage>(
      `WITH last AS (
         SELECT m.created_at FROM conversations v JOIN messages m ON m.id = v.latest_inbound_id
          WHERE v.location_id = $1 AND v.id = $2 AND v.latest_inbound_id = $3 AND v.contact_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM call_follow_ups f WHERE f.last_message_id = $3)
       ), decided AS (
         SELECT max(read_to) AS at FROM call_follow_ups
          WHERE location_id = $1 AND conversation_id = $2 AND status IN ('approved', 'dismissed')
       )
       SELECT m.direction, ${BODY} AS body, m.created_at, m.created_at::text AS exact
         FROM messages m, last, decided
        WHERE m.location_id = $1 AND m.conversation_id = $2 AND ${WAS_SAID}
          AND m.created_at >= last.created_at - interval '7 days'
          AND (decided.at IS NULL OR m.created_at > decided.at)
        ORDER BY m.created_at, m.id`,
      [this.locationId, conversationId, messageId],
    )
  }

  /** Saves the suggestion from these messages, in place of one from the same conversation nobody has decided yet. */
  async saveFromMessages(read: MessagesRead, s: Suggestion): Promise<void> {
    await this.db.query(
      `WITH old AS (
         UPDATE call_follow_ups SET status = 'replaced', decided_at = now()
          WHERE location_id = $1 AND conversation_id = $2 AND status = 'waiting' AND last_message_id <> $3
       )
       INSERT INTO call_follow_ups (id, location_id, contact_id, conversation_id, last_message_id, read_from, read_to, note, next_step, due_on, quote, fields, status)
       SELECT $4, v.location_id, v.contact_id, v.id, $3, $5, $6, $7, $8, $9, $10, $11::jsonb, $12
         FROM conversations v WHERE v.location_id = $1 AND v.id = $2 AND v.contact_id IS NOT NULL
       ON CONFLICT (last_message_id) DO NOTHING`,
      [
        this.locationId, read.conversationId, read.messageId, nanoid(), read.from, read.to,
        s.note, s.nextStep, s.dueOn, s.quote, JSON.stringify(s.fields), isEmpty(s) ? 'nothing' : 'waiting',
      ],
    )
  }

  async waiting(): Promise<FollowUp[]> {
    const rows = await this.db.query<FollowUp>(
      `SELECT f.id, f.contact_id, c.name AS contact_name, f.call_id, f.conversation_id,
              CASE WHEN f.call_id IS NULL THEN 'messages' ELSE 'call' END AS source,
              COALESCE(k.direction, 'inbound') AS direction, COALESCE(k.created_at, f.read_to) AS called_at,
              f.note, f.next_step, f.due_on::text, f.quote, ${SUGGESTED} AS fields, ${inCharge('f', 'f.contact_id')},
              CASE WHEN f.call_id IS NULL THEN (
                SELECT right(string_agg(CASE m.direction WHEN 'inbound' THEN 'Customer: ' ELSE 'Business: ' END || ${BODY}, E'\\n' ORDER BY m.created_at, m.id), 2000)
                  FROM messages m
                 WHERE m.location_id = f.location_id AND m.conversation_id = f.conversation_id AND ${WAS_SAID}
                   AND m.created_at BETWEEN f.read_from AND f.read_to
              ) ELSE left(COALESCE(NULLIF(btrim(k.transcript), ''), btrim(k.summary)), 2000) END AS words
         FROM call_follow_ups f
         LEFT JOIN calls k ON k.id = f.call_id
         JOIN contacts c ON c.id = f.contact_id AND c.archived_at IS NULL
        WHERE f.location_id = $1 AND f.status = 'waiting'
        ORDER BY f.created_at DESC, f.id
        LIMIT 100`,
      [this.locationId],
    )
    // A field that already holds the value has nothing to approve, and neither has a card with only such fields.
    return rows
      .map((row) => ({ ...row, fields: row.fields.filter((field) => field.now !== field.value) }))
      .filter((row) => row.note || row.next_step || row.fields.length)
  }

  /** The fields this suggestion may fill, or undefined when there is no such suggestion. */
  async suggestedFields(id: string): Promise<SuggestedField[] | undefined> {
    const [row] = await this.db.query<{ fields: SuggestedField[] }>(
      `SELECT ${SUGGESTED} AS fields FROM call_follow_ups f JOIN contacts c ON c.id = f.contact_id WHERE f.location_id = $1 AND f.id = $2`,
      [this.locationId, id],
    )
    return row?.fields
  }

  /**
   * A person's yes: marks the suggestion approved and saves the exact note, next step and field values they chose, in one statement,
   * so two people approving at once save it once. The next step goes to the contact's owner while they are on the team.
   */
  async approve(id: string, by: string, chosen: { note: string | null; nextStep: string | null; dueAt: string | null; fields: Record<string, FieldValue> }): Promise<boolean> {
    const rows = await this.db.query(
      `WITH yes AS (
         UPDATE call_follow_ups
            SET status = 'approved', decided_by = $3, decided_at = now(),
                approved_note = $4::text, approved_step = $5::text, approved_due_at = $6::timestamptz,
                approved_fields = NULLIF($9::jsonb, '{}')
          WHERE location_id = $1 AND id = $2 AND status = 'waiting'
         RETURNING location_id, contact_id
       ), note AS (
         INSERT INTO contact_notes (id, location_id, contact_id, body, author)
         SELECT $7, yes.location_id, yes.contact_id, $4::text, (SELECT name FROM operators WHERE id = $3)
           FROM yes WHERE $4::text IS NOT NULL
       ), step AS (
         INSERT INTO contact_tasks (id, location_id, contact_id, title, due_at, assignee)
         SELECT $8, yes.location_id, yes.contact_id, $5::text, $6::timestamptz,
                (SELECT o.operator_id FROM operator_locations o JOIN contacts c ON c.id = yes.contact_id AND c.owner_id = o.operator_id
                  WHERE o.location_id = yes.location_id)
           FROM yes WHERE $5::text IS NOT NULL
       ), filled AS (
         UPDATE contacts c SET custom_fields = COALESCE(c.custom_fields, '{}') || $9::jsonb, updated_at = now()
           FROM yes WHERE c.location_id = yes.location_id AND c.id = yes.contact_id AND $9::jsonb <> '{}'
       )
       SELECT 1 FROM yes`,
      [this.locationId, id, by, chosen.note, chosen.nextStep, chosen.dueAt, nanoid(), nanoid(), JSON.stringify(chosen.fields)],
    )
    return rows.length > 0
  }

  async dismiss(id: string, by: string): Promise<boolean> {
    const rows = await this.db.query(
      `UPDATE call_follow_ups SET status = 'dismissed', decided_by = $3, decided_at = now()
        WHERE location_id = $1 AND id = $2 AND status = 'waiting' RETURNING id`,
      [this.locationId, id, by],
    )
    return rows.length > 0
  }

  async exists(id: string): Promise<boolean> {
    return (await this.db.query('SELECT 1 FROM call_follow_ups WHERE location_id = $1 AND id = $2', [this.locationId, id])).length > 0
  }
}

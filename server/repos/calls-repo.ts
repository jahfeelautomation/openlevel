import { CONTACT_NAME } from './contact-name'
import { nanoid } from 'nanoid'
import { normalizePhone } from '../lib/contact-match'
import { LocationScopedRepo } from './base-repo'

export type CallDirection = 'inbound' | 'outbound'

export interface Call {
  id: string
  location_id: string
  contact_id: string | null
  direction: CallDirection
  from_number: string | null
  to_number: string | null
  status: string
  duration_seconds: number | null
  recording_url: string | null
  transcript: string | null
  summary: string | null
  provider: string
  /** The provider's own call id (Twilio CallSid / Vapi call id) — what a
   *  webhook delivery correlates against. */
  external_id: string | null
  created_at: string
}

export interface CallCreateInput {
  contactId?: string | null
  direction: CallDirection
  fromNumber?: string | null
  toNumber?: string | null
  status?: string
  provider: string
  externalId?: string | null
}

/** One call event as a provider webhook hands it over — already normalized by
 *  the voice adapter. Absent fields mean "no news"; the row keeps its value. */
export interface CallUpsertInput {
  provider: string
  externalId: string
  direction: CallDirection
  status: string
  fromNumber?: string | null
  toNumber?: string | null
  durationSeconds?: number | null
  recordingUrl?: string | null
  transcript?: string | null
  summary?: string | null
}

/** Once a call reached one of these, a late or replayed status delivery must
 *  not drag it back to 'ringing'. */
const ENDED = ['completed', 'failed', 'busy', 'no-answer', 'voicemail']
const TERMINAL = `(${ENDED.map((s) => `'${s}'`).join(',')})`
export const callEnded = (status: string) => ENDED.includes(status)

/** The customer's number on a call, in the form contacts store phones (null when there is none). */
function customerPhone(input: { direction: CallDirection; fromNumber?: string | null; toNumber?: string | null }): string | null {
  const raw = input.direction === 'inbound' ? input.fromNumber : input.toNumber
  if (!raw) return null
  const n = normalizePhone(raw)
  return /\d/.test(n) ? n : null
}

/**
 * The call log for one location (Module 52). Rows arrive two ways: `create`
 * when this app places an outbound call, and `upsertExternal` when a provider
 * webhook reports one — including inbound calls we never placed, which insert
 * honestly instead of being dropped. Nothing here invents a call, a duration,
 * or a transcript; every field is what the provider reported.
 */
export class CallsRepo extends LocationScopedRepo {
  list(): Promise<(Call & { contact_name: string | null })[]> {
    return this.db.query(
      `SELECT t.*, ${CONTACT_NAME} FROM calls t WHERE location_id = $1 ORDER BY created_at DESC`,
      [this.locationId],
    )
  }

  /** Calls since a moment, newest first, with a short piece of what was said instead of all of it. */
  since(from: string): Promise<(Pick<Call, 'id' | 'contact_id' | 'direction' | 'status' | 'from_number' | 'to_number' | 'created_at'> & { contact_name: string | null; words: string | null })[]> {
    return this.db.query(
      `SELECT t.id, t.contact_id, t.direction, t.status, t.from_number, t.to_number, t.created_at, ${CONTACT_NAME},
              COALESCE(NULLIF(left(btrim(t.summary), 300), ''), right(btrim(t.transcript), 300)) AS words
         FROM calls t WHERE t.location_id = $1 AND t.created_at >= $2 ORDER BY t.created_at DESC, t.id`,
      [this.locationId, from],
    )
  }

  async get(id: string): Promise<Call | undefined> {
    const rows = await this.scopedSelect<Call>('SELECT * FROM calls WHERE id=$2', [id])
    return rows[0]
  }

  async create(input: CallCreateInput): Promise<Call> {
    const id = nanoid()
    const rows = await this.scopedWrite<Call>(
      `INSERT INTO calls
         (id, location_id, contact_id, direction, from_number, to_number, status, provider, external_id)
       VALUES ($2,$1,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        id,
        input.contactId ?? null,
        input.direction,
        input.fromNumber ?? null,
        input.toNumber ?? null,
        input.status ?? 'queued',
        input.provider,
        input.externalId ?? null,
      ],
    )
    return rows[0]!
  }

  /** Apply one webhook event: insert the call if this is the first we hear of
   *  it (e.g. a Vapi inbound call), otherwise patch the row we created at
   *  placement. COALESCE keeps every already-known fact when the event has no
   *  news for that field, the status CASE refuses to downgrade a terminal
   *  status (providers retry and deliveries can land out of order), and
   *  contact/direction/numbers from placement are never overwritten. Single
   *  statement — no TOCTOU window. */
  async upsertExternal(input: CallUpsertInput): Promise<{ call: Call; inserted: boolean }> {
    const id = nanoid()
    const rows = await this.scopedWrite<Call & { inserted: boolean }>(
      `INSERT INTO calls
         (id, location_id, contact_id, direction, from_number, to_number, status, duration_seconds,
          recording_url, transcript, summary, provider, external_id)
       VALUES ($2,$1,(SELECT id FROM contacts WHERE location_id = $1 AND archived_at IS NULL AND $13::text = ANY(phones)
                       ORDER BY created_at, id LIMIT 1),$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (location_id, provider, external_id) WHERE external_id IS NOT NULL
       DO UPDATE SET
         contact_id = COALESCE(calls.contact_id, EXCLUDED.contact_id),
         status = CASE
           WHEN calls.status = 'voicemail' THEN calls.status
           WHEN EXCLUDED.status = 'voicemail' AND calls.status IN ('completed','no-answer') THEN 'voicemail'
           WHEN calls.status IN ${TERMINAL} THEN calls.status
           ELSE EXCLUDED.status END,
         duration_seconds = CASE WHEN calls.status = 'voicemail' AND calls.duration_seconds IS NOT NULL
                                 THEN calls.duration_seconds ELSE COALESCE(EXCLUDED.duration_seconds, calls.duration_seconds) END,
         recording_url = COALESCE(EXCLUDED.recording_url, calls.recording_url),
         transcript = COALESCE(EXCLUDED.transcript, calls.transcript),
         summary = COALESCE(EXCLUDED.summary, calls.summary)
       RETURNING *, (xmax = 0) AS inserted`,
      [
        id,
        input.direction,
        input.fromNumber ?? null,
        input.toNumber ?? null,
        input.status,
        input.durationSeconds ?? null,
        input.recordingUrl ?? null,
        input.transcript ?? null,
        input.summary ?? null,
        input.provider,
        input.externalId,
        // The customer's side of the call: who called us, or who we called.
        customerPhone(input),
      ],
    )
    const { inserted, ...call } = rows[0]!
    return { call: call as Call, inserted }
  }

  /** Claim a call's one missed-call text-back. True only for the caller that set it. */
  async claimTextback(callId: string): Promise<boolean> {
    const rows = await this.scopedWrite<{ id: string }>(
      `UPDATE calls SET textback_sent_at = now() WHERE location_id = $1 AND id = $2 AND textback_sent_at IS NULL RETURNING id`,
      [callId],
    )
    return rows.length > 0
  }

  /** Keep one sentence of a call. The same one sent twice is kept once, and one from a call we don't know is dropped. */
  async hear(externalId: string, said: { place: number; who: 'customer' | 'business'; words: string }): Promise<void> {
    await this.scopedWrite(
      `INSERT INTO call_lines (call_id, place, who, words)
       SELECT id, $3, $4, $5 FROM calls WHERE location_id = $1 AND provider = 'twilio' AND external_id = $2
       ON CONFLICT (call_id, place) DO NOTHING`,
      [externalId, said.place, said.who, said.words],
    )
  }

  /**
   * Put the sentences on the call as its transcript, in order, and return the call's id. While the call is still going
   * (`over` false) only a call that already has them changes. A call nobody answered never gets any.
   */
  async writeDown(externalId: string, over: boolean): Promise<string | null> {
    const rows = await this.scopedWrite<{ id: string }>(
      `UPDATE calls c SET transcript = l.said
         FROM (SELECT call_id, string_agg(CASE who WHEN 'customer' THEN 'Customer: ' ELSE 'Business: ' END || words, E'\\n' ORDER BY place) AS said
                 FROM call_lines WHERE call_id = (SELECT id FROM calls WHERE location_id = $1 AND provider = 'twilio' AND external_id = $2)
                GROUP BY call_id) l
        WHERE c.location_id = $1 AND c.id = l.call_id AND c.status NOT IN ('voicemail','no-answer','busy','failed')
          AND ($3 OR c.transcript IS NOT NULL)
       RETURNING c.id`,
      [externalId, over],
    )
    return rows[0]?.id ?? null
  }

  /** Drop what was heard on a call that turned out to have nobody on the other end. */
  async forgetWords(externalId: string): Promise<void> {
    await this.scopedWrite(
      `DELETE FROM call_lines WHERE call_id = (SELECT id FROM calls WHERE location_id = $1 AND provider = 'twilio' AND external_id = $2)`,
      [externalId],
    )
  }

  /** Attach a call to a contact it has none yet. */
  async linkContact(callId: string, contactId: string): Promise<void> {
    await this.scopedWrite(`UPDATE calls SET contact_id = $3 WHERE location_id = $1 AND id = $2 AND contact_id IS NULL`, [callId, contactId])
  }

  /**
   * Put a finished call on its contact's timeline, once, and keep that one row current (a provider such as Vapi reports
   * the length, summary and recording in a later delivery than the one that ends the call) (workflows/call-history/CONTEXT.md). Nothing is added for a
   * call still ringing or in progress, or one no contact owns. The unique index on the call's id makes a repeated
   * or racing delivery refresh that row, never add a second. Returns whether a row was added.
   */
  async recordHistory(callId: string): Promise<boolean> {
    const rows = await this.scopedWrite<{ id: string; inserted: boolean }>(
      `INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload, actor_type)
       SELECT $3, c.location_id, c.contact_id, 'call', 'calls', c.id,
              jsonb_build_object('direction', c.direction, 'status', c.status, 'duration_seconds', c.duration_seconds,
                                 'from', c.from_number, 'to', c.to_number,
                                 'recorded', c.recording_url IS NOT NULL, 'summary', c.summary,
                                 'transcript', left(c.transcript, 500)),
              CASE WHEN c.direction = 'inbound' THEN 'contact' ELSE NULL END
         FROM calls c
        WHERE c.location_id = $1 AND c.id = $2 AND c.contact_id IS NOT NULL AND c.status IN ${TERMINAL}
       ON CONFLICT (ref_id) WHERE type = 'call' AND ref_table = 'calls'
       DO UPDATE SET payload = EXCLUDED.payload, contact_id = EXCLUDED.contact_id
       RETURNING id, (xmax = 0) AS inserted`,
      [callId, nanoid()],
    )
    return rows[0]?.inserted === true
  }
}

import { LocationScopedRepo } from './base-repo'
import type { InvoiceItem } from './invoices-repo'
import { BODY, WAS_SAID } from './said'

/** A record a recap line came from: enough to name it and open it. */
export interface RecapSource {
  kind: 'details' | 'message' | 'call' | 'note' | 'task' | 'deal' | 'appointment' | 'invoice'
  id: string
  conversation_id?: string
  /** Whose record it is, for a link from somewhere other than that contact's page. */
  contact_id?: string
  label: string
  /** When it happened. Null for things that have no day of their own. */
  at: string | null
}

export interface RecapLine {
  part: 'who' | 'happened' | 'next'
  text: string
  sources: RecapSource[]
}

export interface SavedRecap {
  lines: RecapLine[]
  read_hash: string
  written_at: string
}

export interface ContactHistory {
  person: { name: string | null; state: string | null; tags: string[] | null; custom_fields: Record<string, unknown> | null; created_at: string; referred_by: string | null }
  messages: { id: string; conversation_id: string; channel: string; direction: string; body: string; created_at: string }[]
  calls: { id: string; direction: string; status: string; words: string | null; created_at: string }[]
  notes: { id: string; body: string; author: string | null; created_at: string }[]
  tasks: { id: string; title: string; body: string | null; due_at: string | null }[]
  deals: { id: string; name: string; status: string; value_cents: string | number | null; stage: string; pipeline: string }[]
  appointments: { id: string; title: string; status: string; starts_at: string }[]
  invoices: { id: string; number: string; status: string; currency: string; items: InvoiceItem[]; created_at: string }[]
}

/** The saved recap of a contact, and the history a new one is written from (workflows/contact-recap/CONTEXT.md). */
export class ContactRecapsRepo extends LocationScopedRepo {
  /** The latest of everything saved about one contact, newest first, or null when the contact is not here. */
  async history(contactId: string): Promise<ContactHistory | null> {
    const of = <T>(sql: string) => this.db.query<T>(sql, [this.locationId, contactId])
    const [person] = await of<ContactHistory['person']>(
      `SELECT c.name, c.state, c.tags, c.custom_fields, c.created_at, r.name AS referred_by
         FROM contacts c LEFT JOIN contacts r ON r.id = c.referred_by AND r.location_id = c.location_id
        WHERE c.location_id = $1 AND c.id = $2 AND c.merged_into IS NULL`,
    )
    if (!person) return null
    const [messages, calls, notes, tasks, deals, appointments, invoices] = await Promise.all([
      of<ContactHistory['messages'][number]>(
        `SELECT m.id, m.conversation_id, m.channel, m.direction, left(${BODY}, 500) AS body, m.created_at
           FROM messages m WHERE m.location_id = $1 AND m.contact_id = $2 AND ${WAS_SAID}
          ORDER BY m.created_at DESC, m.id LIMIT 40`,
      ),
      of<ContactHistory['calls'][number]>(
        `SELECT id, direction, status, COALESCE(NULLIF(left(btrim(summary), 1500), ''), right(btrim(transcript), 1500)) AS words, created_at
           FROM calls WHERE location_id = $1 AND contact_id = $2 ORDER BY created_at DESC, id LIMIT 10`,
      ),
      of<ContactHistory['notes'][number]>(
        `SELECT id, left(body, 1000) AS body, author, created_at
           FROM contact_notes WHERE location_id = $1 AND contact_id = $2 ORDER BY pinned DESC, created_at DESC, id LIMIT 20`,
      ),
      of<ContactHistory['tasks'][number]>(
        `SELECT id, title, left(body, 500) AS body, due_at
           FROM contact_tasks WHERE location_id = $1 AND contact_id = $2 AND completed_at IS NULL ORDER BY due_at, id LIMIT 10`,
      ),
      of<ContactHistory['deals'][number]>(
        `SELECT o.id, o.name, o.status, o.value_cents, s.name AS stage, p.name AS pipeline
           FROM opportunities o JOIN pipeline_stages s ON s.id = o.stage_id JOIN pipelines p ON p.id = o.pipeline_id
          WHERE o.location_id = $1 AND o.contact_id = $2 ORDER BY (o.status = 'open') DESC, o.updated_at DESC, o.id LIMIT 5`,
      ),
      of<ContactHistory['appointments'][number]>(
        `SELECT id, title, status, starts_at
           FROM appointments WHERE location_id = $1 AND contact_id = $2 ORDER BY starts_at DESC, id LIMIT 5`,
      ),
      of<ContactHistory['invoices'][number]>(
        `SELECT id, number, status, currency, items, created_at
           FROM invoices WHERE location_id = $1 AND contact_id = $2 ORDER BY created_at DESC, id LIMIT 5`,
      ),
    ])
    return { person, messages, calls, notes, tasks, deals, appointments, invoices }
  }

  async saved(contactId: string): Promise<SavedRecap | null> {
    const [row] = await this.db.query<SavedRecap>(
      'SELECT lines, read_hash, written_at FROM contact_recaps WHERE location_id = $1 AND contact_id = $2',
      [this.locationId, contactId],
    )
    return row ?? null
  }

  async save(contactId: string, lines: RecapLine[], readHash: string): Promise<SavedRecap | null> {
    const [row] = await this.db.query<SavedRecap>(
      `INSERT INTO contact_recaps (contact_id, location_id, lines, read_hash)
       SELECT id, location_id, $3::jsonb, $4 FROM contacts WHERE location_id = $1 AND id = $2 AND merged_into IS NULL
       ON CONFLICT (contact_id) DO UPDATE SET lines = excluded.lines, read_hash = excluded.read_hash, written_at = now()
       RETURNING lines, read_hash, written_at`,
      [this.locationId, contactId, JSON.stringify(lines), readHash],
    )
    return row ?? null
  }
}

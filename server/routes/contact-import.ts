import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { cleanRow, type SkipReason } from '../lib/contact-import'
import { matchKey, normalizeEmail, normalizePhone } from '../lib/contact-match'
import { coerceCustomFieldValue } from '../lib/custom-field-key'
import { ContactsRepo } from '../repos/contacts-repo'
import { CustomFieldsRepo } from '../repos/custom-fields-repo'
import { OptOutsRepo } from '../repos/opt-outs-repo'

/** The most rows one file can have, and the most saved in one call. src/lib/csv.ts keeps the same numbers. */
export const IMPORT_MAX = 10_000
export const IMPORT_CHUNK = 500

const cell = z.string().max(500).optional()
const person = { name: cell, phone: cell, email: cell }
const checkSchema = z.object({ rows: z.array(z.object(person)).min(1).max(IMPORT_MAX) })
const importSchema = z.object({
  rows: z
    .array(
      z.object({
        ...person,
        tags: z.array(z.string().trim().max(100)).max(50).optional(),
        fields: z.record(z.string(), z.string().max(5_000)).optional(),
        doNotContact: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(IMPORT_CHUNK),
  tag: z.string().trim().max(100).optional(),
})

const limit = bodyLimit({
  maxSize: 10 * 1024 * 1024,
  onError: (c) => c.json({ ok: false, error: 'file_too_big' }, 413),
})

/**
 * Contacts from a spreadsheet. Nothing here starts an automation or sends a message, so there is no dispatch.
 * Contract: workflows/contact-import/CONTEXT.md
 */
export function contactImportRoute({ db }: { db: Database }) {
  const app = new Hono<AppEnv>()

  // What an import would do. Saves nothing.
  app.post('/check', limit, zValidator('json', checkSchema), async (c) => {
    const loc = c.get('locationId')
    const skipped: { row: number; reason: SkipReason }[] = []
    const leftOut: { row: number; what: 'phone' | 'email' }[] = []
    const people: { key: string; emailKey: string | null }[] = []
    c.req.valid('json').rows.forEach((raw, row) => {
      const clean = cleanRow(raw)
      if (!clean.ok) return void skipped.push({ row, reason: clean.reason })
      for (const what of clean.leftOut) leftOut.push({ row, what })
      people.push({ key: matchKey(loc, clean.row)!, emailKey: matchKey(loc, { email: clean.row.email }) })
    })
    const known = await new ContactsRepo(db, loc).idsByMatchKey(people.map((p) => p.key))
    const seen = new Set<string>()
    const counts = { created: 0, matched: 0, repeated: 0 }
    for (const { key, emailKey } of people) {
      const id = known.get(key)
      if (seen.has(id ?? key)) counts.repeated++
      else if (id) counts.matched++
      else counts.created++
      seen.add(id ?? key)
      if (emailKey) seen.add(emailKey)
    }
    return c.json({ ok: true, ...counts, skipped, leftOut })
  })

  app.post('/', limit, zValidator('json', importSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const { rows, tag } = c.req.valid('json')
    const contacts = new ContactsRepo(db, loc)
    const optOuts = new OptOutsRepo(db, loc)
    const types = new Map((await new CustomFieldsRepo(db, loc).list()).map((f) => [f.key, f.type]))
    const skipped: { row: number; reason: SkipReason }[] = []
    let created = 0
    for (const [row, raw] of rows.entries()) {
      const clean = cleanRow(raw)
      if (!clean.ok) {
        skipped.push({ row, reason: clean.reason })
        continue
      }
      const { name, phone, email } = clean.row
      const found = await contacts.upsertByMatchReporting(clean.row, 'import')
      const id = found.contact.id
      // Straight after the contact, before anything else that could fail. Sending the rows again also puts it right.
      if (raw.doNotContact) {
        const by = { type: 'person', operatorId } as const
        // Every number and address the person has here, not only the ones in this row.
        const phones = new Set([phone, ...(found.contact.phones ?? []).map(normalizePhone)])
        const emails = new Set([email, ...(found.contact.emails ?? []).map(normalizeEmail)])
        for (const one of phones) if (one) await optOuts.optOut('sms', one, id, by)
        for (const one of emails) if (one) await optOuts.optOut('email', one, id, by)
      }
      if (found.created) created++
      else await contacts.fillBlanks(found.contact, { name, email }, operatorId)
      for (const one of new Set([tag, ...(raw.tags ?? [])])) if (one) await contacts.addTagReporting(id, one, 'import')
      for (const [key, typed] of Object.entries(raw.fields ?? {})) {
        const type = types.get(key)
        const value = type && typed.trim() ? coerceCustomFieldValue(type, typed) : null
        const saved = found.contact.custom_fields?.[key]
        if (value !== null && (saved === undefined || saved === null)) await contacts.setCustomField(id, key, value)
      }
    }
    return c.json({ ok: true, created, matched: rows.length - skipped.length - created, skipped })
  })

  return app
}

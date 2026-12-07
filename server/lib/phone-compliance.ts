import { z } from 'zod'
import type { Database } from '../db/database'
import { LocationsRepo } from '../repos/locations-repo'

/**
 * Texting rules a location can only make stricter (workflows/phone-compliance/CONTEXT.md). `settings.phoneCompliance`
 * holds the quiet hours (texts go only from quietFrom to quietUntil, local time, inside the federal 8am to 9pm window)
 * and the reply to HELP. Nothing here can widen the window or switch texting on.
 */
export const FEDERAL_HOURS = { from: 8, until: 21 } as const

const CTL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g
export const complianceSchema = z
  .object({
    quietFrom: z.number().int().min(FEDERAL_HOURS.from).max(FEDERAL_HOURS.until - 1).optional(),
    quietUntil: z.number().int().min(FEDERAL_HOURS.from + 1).max(FEDERAL_HOURS.until).optional(),
    helpMessage: z.string().max(320).transform((v) => v.replace(CTL, '').trim()).optional(),
  })
  .refine((v) => (v.quietFrom ?? FEDERAL_HOURS.from) < (v.quietUntil ?? FEDERAL_HOURS.until), 'quiet hours must end after they start')
export type ComplianceSettings = z.infer<typeof complianceSchema>

export interface Compliance {
  hours: { from: number; until: number }
  helpMessage: string | null
}

export function readCompliance(settings: unknown): Compliance {
  const raw = ((settings as Record<string, unknown> | null | undefined)?.phoneCompliance ?? {}) as Record<string, unknown>
  const from = Number.isInteger(raw.quietFrom) ? (raw.quietFrom as number) : FEDERAL_HOURS.from
  const until = Number.isInteger(raw.quietUntil) ? (raw.quietUntil as number) : FEDERAL_HOURS.until
  // Hours outside the federal window, or backwards, are ignored as a pair; the HELP words are read on their own.
  const ok = from >= FEDERAL_HOURS.from && until <= FEDERAL_HOURS.until && from < until
  const help = typeof raw.helpMessage === 'string' ? raw.helpMessage.replace(CTL, '').trim().slice(0, 320) : ''
  return { hours: ok ? { from, until } : { ...FEDERAL_HOURS }, helpMessage: help || null }
}

export async function complianceFor(db: Database, locationId: string): Promise<Compliance & { locationName: string }> {
  const location = await new LocationsRepo(db).getById(locationId)
  return { ...readCompliance(location?.settings), locationName: location?.name ?? 'This business' }
}

export async function saveCompliance(db: Database, locationId: string, patch: ComplianceSettings): Promise<void> {
  await db.query(
    `UPDATE locations
        SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{phoneCompliance}',
              COALESCE(settings -> 'phoneCompliance', '{}'::jsonb) || $2::jsonb, true)
      WHERE id = $1`,
    [locationId, JSON.stringify(patch)],
  )
}

/** HELP or INFO alone (any letter case, trailing punctuation ignored), like the STOP and START keywords. */
export function isHelpKeyword(body: string | null | undefined): boolean {
  const word = (body ?? '').trim().replace(/[\s.!?]+$/, '').toUpperCase()
  return word === 'HELP' || word === 'INFO'
}

/** What a customer gets back for HELP: the owner's words, or a plain default that names the business and STOP. */
export function helpReply(c: { helpMessage: string | null; locationName: string }): string {
  return c.helpMessage || `${c.locationName.replace(CTL, '')}: reply here to reach us. Reply STOP to opt out. Msg & data rates may apply.`
}

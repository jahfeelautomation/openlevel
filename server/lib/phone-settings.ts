import type { Database } from '../db/database'
import { LocationsRepo } from '../repos/locations-repo'

/**
 * Phone and text switches (workflows/two-way-sms/CONTEXT.md). Every one is off unless an owner turns it on for the
 * location, and missing means off. They live under one key, `settings.phone`, apart from the Sending page, so
 * saving a provider never flips a switch. The AI agent and the assistant have no tool that changes them.
 */
export const PHONE_FEATURES = ['texting', 'dialer', 'inbound_calls', 'numbers', 'agent_may_text', 'agent_may_call'] as const
export type PhoneFeature = (typeof PHONE_FEATURES)[number]

export interface PhoneSwitch {
  on: boolean
  changedBy: string | null
  changedAt: string | null
}
export type PhoneSettings = Record<PhoneFeature, PhoneSwitch>

export function readPhoneSettings(settings: unknown): PhoneSettings {
  const phone = ((settings as Record<string, unknown> | null | undefined)?.phone ?? {}) as Record<string, unknown>
  const out = {} as PhoneSettings
  for (const f of PHONE_FEATURES) {
    const raw = phone[f] as Partial<PhoneSwitch> | undefined
    out[f] = {
      on: raw?.on === true,
      changedBy: typeof raw?.changedBy === 'string' ? raw.changedBy : null,
      changedAt: typeof raw?.changedAt === 'string' ? raw.changedAt : null,
    }
  }
  return out
}

/** Read fresh on every use, so turning a switch off stops the next text or call. */
export async function phoneSettings(db: Database, locationId: string): Promise<PhoneSettings> {
  const location = await new LocationsRepo(db).getById(locationId)
  return readPhoneSettings(location?.settings)
}

export async function phoneFeatureOn(db: Database, locationId: string, feature: PhoneFeature): Promise<boolean> {
  return (await phoneSettings(db, locationId))[feature].on
}

export async function setPhoneFeature(
  db: Database,
  locationId: string,
  feature: PhoneFeature,
  on: boolean,
  operatorId: string,
): Promise<void> {
  await db.query(
    `UPDATE locations
        SET settings = jsonb_set(
              jsonb_set(COALESCE(settings, '{}'::jsonb), '{phone}', COALESCE(settings -> 'phone', '{}'::jsonb), true),
              ARRAY['phone', $2::text], $3::jsonb, true)
      WHERE id = $1`,
    [locationId, feature, JSON.stringify({ on, changedBy: operatorId, changedAt: new Date().toISOString() })],
  )
}

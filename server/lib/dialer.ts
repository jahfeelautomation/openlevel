import type { Database } from '../db/database'
import { LocationsRepo } from '../repos/locations-repo'
import { phoneSettings } from './phone-settings'
import { resolveSecret } from './vault'
import { resolveTwilioAccount } from './sending/twilio-account'

/** Twilio forbids some characters in an identity, so an operator id is mapped to a safe, reversible one. */
export const identityFor = (operatorId: string) => `op_${operatorId.replace(/-/g, '_')}`
export const OP_IDENTITY = /^op_[A-Za-z0-9_]{1,64}$/

export type DialerAccount =
  | { ok: true; accountSid: string; authToken: string; apiKeySid: string; apiKeySecret: string; twimlAppSid: string; slug: string; number: string | null }
  | { ok: false; reason: string }

/** The extra keys a browser dialer needs, by name: `<slug>:twilio:api_key_sid`, `api_key_secret` and `twiml_app_sid`. */
export async function resolveDialerAccount(db: Database, locationId: string): Promise<DialerAccount> {
  const base = await resolveTwilioAccount(db, locationId)
  if (!base.ok) return base
  const apiKeySid = resolveSecret(`${base.slug}:twilio:api_key_sid`)
  const apiKeySecret = resolveSecret(`${base.slug}:twilio:api_key_secret`)
  const twimlAppSid = resolveSecret(`${base.slug}:twilio:twiml_app_sid`)
  if (!apiKeySid || !apiKeySecret || !twimlAppSid) return { ok: false, reason: 'the dialer keys are not configured' }
  return { ...base, apiKeySid, apiKeySecret, twimlAppSid }
}

export type AppPlatform = 'ios' | 'android'

/** Twilio's id for waking this kind of phone (`<slug>:twilio:push_credential_ios` or `_android`), or null when calls may not ring an app. */
export async function pushCredentialFor(db: Database, locationId: string, slug: string, platform: AppPlatform | undefined): Promise<string | null> {
  if (!platform || !(await phoneSettings(db, locationId)).inbound_calls.on) return null
  return resolveSecret(`${slug}:twilio:push_credential_${platform}`) ?? null
}

/** The people whose app rings for a call to this location. Never the agents login, and nobody while the dialer is off. */
export async function appsToRing(db: Database, locationId: string, limit: number): Promise<string[]> {
  if (!(await phoneSettings(db, locationId)).dialer.on) return []
  const rows = await db.query<{ id: string }>(
    `SELECT o.id FROM operators o JOIN operator_locations ol ON ol.operator_id = o.id AND ol.location_id = $1
      WHERE ol.rings_app AND o.role <> 'agent' ORDER BY o.created_at, o.id LIMIT $2`,
    [locationId, limit],
  )
  return rows.map((r) => identityFor(r.id))
}

export type DialerWho = { ok: true; operatorId: string; callerId: string | null } | { ok: false; status: 403 | 409; error: string }

/**
 * May this team member place a call, and from which number? The dialer switch must be on. The agents login (the AI's own
 * account) may call only when the location turned "assistant may call" on. The caller id is the number assigned to
 * the person, else the location's own number.
 */
export async function whoMayDial(db: Database, locationId: string, operatorId: string | undefined): Promise<DialerWho> {
  const phone = await phoneSettings(db, locationId)
  if (!phone.dialer.on) return { ok: false, status: 403, error: 'The dialer is switched off for this location.' }
  if (!operatorId) return { ok: false, status: 403, error: 'Sign in to call.' }
  const [op] = await db.query<{ role: string }>(
    'SELECT o.role FROM operators o JOIN operator_locations ol ON ol.operator_id = o.id AND ol.location_id = $2 WHERE o.id = $1',
    [operatorId, locationId],
  )
  if (!op) return { ok: false, status: 403, error: 'You are not on this location\'s team.' }
  if (op.role === 'agent' && !phone.agent_may_call.on) return { ok: false, status: 403, error: 'The assistant may not place calls from this location. A person must.' }
  const [assigned] = await db.query<{ e164: string }>('SELECT e164 FROM phone_numbers WHERE location_id=$1 AND operator_id=$2 ORDER BY created_at LIMIT 1', [locationId, operatorId])
  const location = await new LocationsRepo(db).getById(locationId)
  const sending = (location?.settings?.sending ?? {}) as { smsFrom?: string }
  return { ok: true, operatorId, callerId: assigned?.e164 ?? sending.smsFrom ?? null }
}

/** The team member behind a dialer identity, only if they are on this location's team. */
export async function operatorForIdentity(db: Database, locationId: string, identity: string): Promise<string | null> {
  if (!OP_IDENTITY.test(identity)) return null
  const rows = await db.query<{ id: string }>('SELECT o.id FROM operators o JOIN operator_locations ol ON ol.operator_id = o.id AND ol.location_id = $1', [locationId])
  return rows.find((r) => identityFor(r.id) === identity)?.id ?? null
}

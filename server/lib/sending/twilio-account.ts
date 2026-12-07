import type { Database } from '../../db/database'
import { LocationsRepo } from '../../repos/locations-repo'
import { resolveSecret } from '../vault'
import type { SendingSettings } from './resolve'

export type TwilioAccount =
  | { ok: true; accountSid: string; authToken: string; number: string | null; slug: string }
  | { ok: false; reason: string }

/**
 * The location's own Twilio account, for webhook checks and native texting: `<slug>:twilio:account_sid` and
 * `<slug>:twilio:auth_token` from the vault layer. The number is the one chosen under settings.sending.smsFrom.
 * A reason is returned instead of a throw so a route can answer plainly; the keys never leave this function except
 * to the caller that signs or sends.
 */
export async function resolveTwilioAccount(db: Database, locationId: string): Promise<TwilioAccount> {
  const location = await new LocationsRepo(db).getById(locationId)
  if (!location) return { ok: false, reason: 'location not found' }
  const sending = (location.settings?.sending ?? {}) as SendingSettings
  if (sending.smsProvider !== 'twilio') return { ok: false, reason: 'no sms provider connected' }
  const slug = location.client_slug ?? location.slug
  const accountSid = resolveSecret(`${slug}:twilio:account_sid`)
  const authToken = resolveSecret(`${slug}:twilio:auth_token`)
  if (!accountSid || !authToken) return { ok: false, reason: 'twilio keys are not configured' }
  return { ok: true, accountSid, authToken, number: sending.smsFrom || null, slug }
}

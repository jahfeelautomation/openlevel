import type { Context } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { type PhoneFeature, phoneFeatureOn } from './phone-settings'
import { resolveTwilioAccount } from './sending/twilio-account'
import { deliveredUrl, verifyTwilioSignature } from './twilio-signature'

export interface AdmittedTwilio {
  locationId: string
  params: URLSearchParams
  number: string | null
  accountSid: string
  authToken: string
}

/**
 * The checks every public Twilio webhook shares, in this order: the location's switch is on (else 404), it has its own
 * Twilio keys (else 404), the signature over the exact URL and raw body is good (else 401), and the delivery names that
 * same Twilio account (else 403). Returns the parsed form, or the response to send instead.
 */
export async function admitTwilio(
  c: Context<AppEnv>,
  db: Database,
  allowed: PhoneFeature | ((db: Database, locationId: string) => Promise<boolean>),
): Promise<AdmittedTwilio | Response> {
  const locationId = c.req.param('locationId') ?? ''
  const rawBody = await c.req.text()
  if (!(await (typeof allowed === 'string' ? phoneFeatureOn(db, locationId, allowed) : allowed(db, locationId)))) return c.json({ error: 'not found' }, 404)
  const account = await resolveTwilioAccount(db, locationId)
  if (!account.ok) return c.json({ error: 'not found' }, 404)
  const ok = verifyTwilioSignature({
    authToken: account.authToken,
    url: deliveredUrl(c),
    rawBody,
    signature: c.req.header('x-twilio-signature'),
  })
  if (!ok) return c.json({ error: 'invalid signature' }, 401)
  const params = new URLSearchParams(rawBody)
  if (params.get('AccountSid') !== account.accountSid) return c.json({ error: 'wrong account' }, 403)
  return { locationId, params, number: account.number, accountSid: account.accountSid, authToken: account.authToken }
}

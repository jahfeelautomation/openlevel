import type { Database } from '../../db/database'
import { LocationsRepo } from '../../repos/locations-repo'
import { resolveSmsSender, type ResolvedSmsSender, type SendingSettings } from './resolve'

/**
 * New-lead text to the OWNER (workflows/lead-alert/CONTEXT.md).
 *
 * When a public form comes in, the location's own Twilio number texts the owner's own cell
 * (settings.sending.leadAlertTo) so they can call the lead back fast. It never texts the lead.
 * Off unless the owner saved a number; a submission marked as a test (values.test starting with
 * "yes") never texts. Failures are returned, never thrown, so a form submit can't break on them.
 */
export type LeadAlertResult =
  | { sent: true; externalId: string }
  | { sent: false; reason: string }

export interface LeadAlertInput {
  locationId: string
  formName: string
  contactId: string
  values: Record<string, string>
}

const MAX_BODY = 600

export function isTestSubmission(values: Record<string, string>): boolean {
  return /^\s*yes\b/i.test(values.test ?? '')
}

/** Short plain-text alert. Only the fields an owner needs to call back and price the job. */
export function leadAlertBody(input: LeadAlertInput, appUrl: string): string {
  const v = input.values
  const pick = (...keys: string[]) => keys.map((k) => v[k]?.trim()).find((x) => x) ?? ''
  const name = pick('full_name', 'name')
  const phone = pick('phone')
  const place = [pick('city'), pick('zip')].filter(Boolean).join(' ')
  const job = pick('items', 'job', 'message', 'details')
  const flags = pick('red_flags')
  const lines = [
    `New lead (${input.formName})`,
    [name, phone].filter(Boolean).join(' '),
    place,
    job ? `Job: ${job}` : '',
    pick('photos') ? 'Has photos' : '',
    flags ? `Check: ${flags}` : '',
    appUrl ? `${appUrl}/contacts/${input.contactId}` : '',
  ].filter(Boolean)
  const body = lines.join('\n')
  return body.length > MAX_BODY ? `${body.slice(0, MAX_BODY - 3)}...` : body
}

export async function sendLeadAlert(
  db: Database,
  input: LeadAlertInput,
  deps: { resolveSms?: (db: Database, loc: string) => Promise<ResolvedSmsSender>; appUrl?: string } = {},
): Promise<LeadAlertResult> {
  if (isTestSubmission(input.values)) return { sent: false, reason: 'test submission' }
  const location = await new LocationsRepo(db).getById(input.locationId)
  const sending = (location?.settings?.sending ?? {}) as SendingSettings & { leadAlertTo?: string }
  const to = sending.leadAlertTo?.trim()
  if (!to) return { sent: false, reason: 'no lead alert number saved' }

  const resolved = await (deps.resolveSms ?? resolveSmsSender)(db, input.locationId)
  if (!resolved.ok) return { sent: false, reason: resolved.reason }

  const appUrl = (deps.appUrl ?? process.env.PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '')
  try {
    const res = await resolved.sender.sendSms({
      to,
      body: leadAlertBody(input, appUrl),
      signal: AbortSignal.timeout(8000),
    })
    return { sent: true, externalId: res.externalId }
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message.slice(0, 200) : 'send failed' }
  }
}

import type { Database } from '../db/database'
import { CallsRepo, type Call } from '../repos/calls-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import { ConversationsRepo } from '../repos/conversations-repo'
import { MessagesRepo } from '../repos/messages-repo'
import { normalizePhone } from './contact-match'
import { inboundSettings } from './inbound-calls'
import { complianceFor } from './phone-compliance'
import { phoneFeatureOn } from './phone-settings'
import { STATE_ZONES, textingWindow } from './sending/automation-send'
import { createTwilioAdapter } from './sending/twilio-adapter'
import { resolveTwilioAccount } from './sending/twilio-account'
import { textsBlocked } from './text-opt-out'

function withinHoursIn(zone: string, at: Date, hours: { from: number; until: number }): boolean {
  try {
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).formatToParts(at).find((p) => p.type === 'hour')?.value)
    return h >= hours.from && h < hours.until
  } catch {
    return false
  }
}

export type TextbackResult = { sent: true } | { sent: false; reason: string }

/**
 * One text to a caller we missed (workflows/inbound-calls/CONTEXT.md). Every check runs before the claim, the claim
 * (a column set once) runs before the send, so a repeated delivery or a race can never send two. It sends only when
 * Texting is on, the owner turned text-back on with words to send, the caller has not texted STOP, and it is inside
 * texting hours in the caller's state. A caller with no known state is held to the business's own time zone.
 * An unknown caller becomes a contact, the same as a text from a new number.
 */
export async function missedCallTextback(
  db: Database,
  locationId: string,
  call: Call,
  deps: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<TextbackResult> {
  if (call.direction !== 'inbound' || !call.from_number) return { sent: false, reason: 'not an inbound call with a number' }
  if (!(await phoneFeatureOn(db, locationId, 'texting'))) return { sent: false, reason: 'texting is off' }
  const settings = await inboundSettings(db, locationId)
  if (!settings.textBack.on) return { sent: false, reason: 'text-back is off' }
  const account = await resolveTwilioAccount(db, locationId)
  if (!account.ok) return { sent: false, reason: account.reason }
  const ours = call.to_number ? normalizePhone(call.to_number) : account.number
  if (!ours) return { sent: false, reason: 'no number to text from' }

  const caller = normalizePhone(call.from_number)
  const contact = await new ContactsRepo(db, locationId).upsertByMatch({ phone: caller }, 'twilio-call')
  const calls = new CallsRepo(db, locationId)
  await calls.linkContact(call.id, contact.id)
  if (await textsBlocked(db, locationId, contact.id)) return { sent: false, reason: 'the caller texted STOP' }
  // Inside 8am to 9pm where the caller is. When their state is not known, the business's own time zone stands in:
  // they just called us, so they are normally near us, and a reply to someone who called is not a cold text.
  const now = deps.now ?? new Date()
  const quiet = (await complianceFor(db, locationId)).hours
  if (contact.state && STATE_ZONES[contact.state.trim().toUpperCase()]) {
    if (!textingWindow(contact.state, now, quiet).ok) return { sent: false, reason: 'outside texting hours' }
  } else if (!withinHoursIn(settings.timezone, now, quiet)) {
    return { sent: false, reason: 'outside texting hours' }
  }

  if (!(await calls.claimTextback(call.id))) return { sent: false, reason: 'already sent' }

  const conversation = await new ConversationsRepo(db, locationId).upsertByExternal({
    provider: 'twilio',
    externalId: `${caller}|${ours}`,
    contactId: contact.id,
    channel: 'sms',
  })
  let externalId: string | null = null
  let status: 'sent' | 'failed' = 'sent'
  try {
    const adapter = createTwilioAdapter({ accountSid: account.accountSid, authToken: account.authToken, from: ours, fetchImpl: deps.fetchImpl })
    externalId = (await adapter.sendSms({ to: caller, body: settings.textBack.message })).externalId
  } catch {
    status = 'failed'
  }
  await new MessagesRepo(db, locationId).insertOutbound({
    conversationId: conversation.id,
    contactId: contact.id,
    channel: 'sms',
    body: settings.textBack.message,
    authorType: 'automation',
    authorId: null,
    status,
    provider: 'twilio',
    externalId,
  })
  return status === 'sent' ? { sent: true } : { sent: false, reason: 'twilio refused it' }
}

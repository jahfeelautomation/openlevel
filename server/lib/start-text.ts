import type { Database } from '../db/database'
import { ContactsRepo } from '../repos/contacts-repo'
import { ConversationsRepo, type Conversation } from '../repos/conversations-repo'
import { normalizePhone } from './contact-match'
import { phoneFeatureOn } from './phone-settings'
import { resolveTwilioAccount } from './sending/twilio-account'
import { smsThreadKey } from './sms-thread-key'

export type StartText =
  | { ok: true; conversation: Conversation }
  | { ok: false; status: 404 | 409 | 422; error: string }

/**
 * The text thread with a contact, opened if there is none yet. It sends nothing: the first message goes through
 * sendOutboundMessage, which holds every texting rule. The key matches the one an incoming text uses, so the
 * contact's answer lands in this thread.
 */
export async function startText(db: Database, locationId: string, contactId: string): Promise<StartText> {
  const contact = await new ContactsRepo(db, locationId).get(contactId)
  if (!contact) return { ok: false, status: 404, error: 'Contact not found.' }
  const conversations = new ConversationsRepo(db, locationId)
  const open = await conversations.latestText(contactId)
  if (open) return { ok: true, conversation: open }

  const phone = contact.phones[0]
  if (!phone) return { ok: false, status: 422, error: 'This contact has no phone number.' }
  if (!(await phoneFeatureOn(db, locationId, 'texting'))) {
    return { ok: false, status: 409, error: 'Texting is off for this business.' }
  }
  const account = await resolveTwilioAccount(db, locationId)
  if (!account.ok || !account.number) {
    return { ok: false, status: 409, error: 'This business has no texting number set up yet.' }
  }
  const conversation = await conversations.upsertByExternal({
    provider: 'twilio',
    externalId: smsThreadKey(normalizePhone(phone), normalizePhone(account.number)),
    contactId,
    channel: 'sms',
  })
  return { ok: true, conversation }
}

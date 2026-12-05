import type { Database } from '../../db/database'
import { CampaignRecipientsRepo, type NewRecipient } from '../../repos/campaign-recipients-repo'
import type { Campaign } from '../../repos/campaigns-repo'
import { type Contact, ContactsRepo } from '../../repos/contacts-repo'
import { OptOutsRepo } from '../../repos/opt-outs-repo'
import { normalizeEmail, normalizePhone } from '../contact-match'
import { renderTemplate } from '../merge-fields'
import { callProviderOnce } from '../provider-call'
import { resolveEmailSender, resolveSmsSender } from './resolve'

export interface CampaignSendDeps {
  db: Database
  /** Injectable for the local demo and tests. Default to the settings+vault resolvers. */
  resolveEmail?: typeof resolveEmailSender
  resolveSms?: typeof resolveSmsSender
  /** Injectable for tests: how long to wait for the provider. */
  sendTimeoutMs?: number
  /** Pause between provider calls, to stay under Brevo and Twilio rate limits. */
  throttleMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** Sends one campaign message to one address or number. */
export type CampaignSender = (
  msg: { to: string; toName?: string; subject: string; body: string; headers?: Record<string, string> },
  signal: AbortSignal,
) => Promise<unknown>

/** Contacts carrying any of these tags are never messaged by a campaign. Any letter case counts. */
export const SUPPRESSION_TAGS = ['unsubscribed', 'dnd'] as const

const DEFAULT_THROTTLE_MS = 100

/** Find the location's own provider for this channel, or say why there is none. */
export async function resolveCampaignSender(
  deps: CampaignSendDeps,
  locationId: string,
  channel: string,
): Promise<{ ok: true; send: CampaignSender } | { ok: false; reason: string }> {
  if (channel === 'email') {
    const found = await (deps.resolveEmail ?? resolveEmailSender)(deps.db, locationId)
    if (!found.ok) return found
    return {
      ok: true,
      send: ({ to, toName, subject, body, headers }, signal) =>
        found.sender.sendEmail({ to, toName, subject, text: body, headers, signal }),
    }
  }
  const found = await (deps.resolveSms ?? resolveSmsSender)(deps.db, locationId)
  if (!found.ok) return found
  return { ok: true, send: ({ to, body }, signal) => found.sender.sendSms({ to, body, signal }) }
}

/** Why this contact must not be messaged, or null. */
export function blockedReason(contact: Contact | undefined): string | null {
  if (!contact) return 'contact not found'
  if (contact.archived_at) return 'archived'
  const tag = contact.tags.map((t) => t.toLowerCase()).find((t) => (SUPPRESSION_TAGS as readonly string[]).includes(t))
  return tag ?? null
}

/**
 * One row per contact, ready to save with the claim. The first contact to use an
 * address or number gets its send key. Any other contact with it is skipped, and so
 * is an address or number that opted out (workflows/opt-outs/CONTEXT.md).
 */
export function planRecipients(channel: string, contacts: Contact[], optedOut: ReadonlySet<string> = new Set()): NewRecipient[] {
  const isEmail = channel === 'email'
  const used = new Set<string>()
  return contacts.map((contact) => {
    const skip = (detail: string): NewRecipient => ({ contactId: contact.id, status: 'skipped', detail })
    const blocked = blockedReason(contact)
    if (blocked) return skip(blocked)

    const address = (isEmail ? contact.emails[0] : contact.phones[0])?.trim()
    if (!address) return skip(isEmail ? 'no email address' : 'no phone number')

    const sendKey = isEmail ? normalizeEmail(address) : normalizePhone(address)
    if (optedOut.has(sendKey)) return skip('opted out')
    if (used.has(sendKey)) return skip('another contact has the same address or number')
    used.add(sendKey)
    return { contactId: contact.id, status: 'waiting', address, sendKey }
  })
}

/**
 * Work through a campaign's waiting recipients, one at a time. Each is saved as
 * `sending` before its only provider call. If the database fails, this stops and
 * leaves that recipient as `sending`, which is never sent again.
 */
export async function sendWaitingRecipients(
  deps: CampaignSendDeps,
  send: CampaignSender,
  campaign: Campaign,
  customValues: Record<string, string> = {},
  /** Where an email's unsubscribe link points, and the business name it names (workflows/opt-outs). */
  unsubscribe?: { origin: string; business: string },
): Promise<void> {
  const throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const recipients = new CampaignRecipientsRepo(deps.db, campaign.location_id)
  const contacts = new ContactsRepo(deps.db, campaign.location_id)
  const optOuts = new OptOutsRepo(deps.db, campaign.location_id)
  const channel = campaign.channel === 'email' ? 'email' : 'sms'
  let called = false

  for (const { id, contact_id, address } of await recipients.listWaiting(campaign.id)) {
    if (called && throttleMs > 0) await sleep(throttleMs)
    called = false

    // Read the contact again: they may have opted out since the campaign started.
    const contact = contact_id ? await contacts.get(contact_id) : undefined
    const key = address ? (channel === 'email' ? normalizeEmail(address) : normalizePhone(address)) : null
    const blocked =
      blockedReason(contact) ??
      (key ? null : 'no address or number') ??
      ((await optOuts.find(channel, key!)) ? 'opted out' : null)
    if (blocked || !contact || !address) {
      await recipients.move(id, 'waiting', 'skipped', blocked)
      continue
    }

    // Someone else may have taken this recipient. Only the request that moves it may send.
    if (!(await recipients.move(id, 'waiting', 'sending'))) continue

    called = true
    const link =
      channel === 'email' && unsubscribe ? `${unsubscribe.origin}/api/public/unsubscribe/${campaign.location_id}/${id}` : null
    const text = renderTemplate(campaign.body, contact, customValues)
    const result = await callProviderOnce(
      (signal) =>
        send(
          {
            to: address,
            toName: contact.name ?? undefined,
            subject: renderTemplate(campaign.subject ?? campaign.name, contact, customValues),
            body: link ? `${text}\n\nTo stop getting these emails from ${unsubscribe!.business}, open this link: ${link}` : text,
            headers: link ? { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
          },
          signal,
        ),
      deps.sendTimeoutMs,
    )
    const detail =
      result.status === 'failed'
        ? `the provider refused it (${result.error.status})`
        : result.status === 'uncertain'
          ? 'the provider did not confirm it'
          : null
    try {
      await recipients.move(id, 'sending', result.status, detail)
    } catch {
      // The result could not be saved. Try once to record that. If this fails
      // too, it throws and the run stops.
      await recipients.move(id, 'sending', 'uncertain', 'the result could not be saved')
    }
  }
}

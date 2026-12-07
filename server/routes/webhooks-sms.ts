import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { normalizePhone } from '../lib/contact-match'
import { eventKey } from '../lib/event-key'
import { optKeyword } from '../lib/opt-out-keywords'
import { complianceFor, helpReply, isHelpKeyword } from '../lib/phone-compliance'
import { textsBlocked } from '../lib/text-opt-out'
import { admitTwilio } from '../lib/twilio-webhook'
import { ContactsRepo } from '../repos/contacts-repo'
import { ConversationsRepo } from '../repos/conversations-repo'
import { MessagesRepo } from '../repos/messages-repo'
import type { InboundEvent } from './webhooks-chatwoot'

/** Twilio reads the reply to an inbound text as TwiML. An empty one means "no automatic reply". */
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'

/** The conversation thread for one customer number talking to one of the location's numbers. */
export function smsThreadKey(customerPhone: string, ourNumber: string): string {
  return `${customerPhone}|${ourNumber}`
}

export interface SmsWebhookDeps {
  db: Database
  /** Same hook the Chatwoot route uses: the assistant draft and the "inbound message" automations. */
  onInbound?: (e: InboundEvent) => void | Promise<void>
  dispatch?: WorkflowDispatch
}

/**
 * Public Twilio text webhooks (workflows/two-way-sms/CONTEXT.md). Mounted under /api/public/sms with NO session
 * auth: Twilio's signature, checked with the location's own auth token over the exact URL and the raw body before
 * anything is read, is the only credential.
 *
 *   POST /twilio/:locationId          a customer's text (or MMS) arrives
 *   POST /twilio/:locationId/status   the carrier's word on a text we sent
 *
 * A location with texting switched off, no Twilio keys, or an account that is not the one that signed answers like
 * a probe would get: 404 for the first two, 403 for a foreign account.
 */
export function smsWebhookRoute(deps: SmsWebhookDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  const admit = (c: Context<AppEnv>) => admitTwilio(c, deps.db, 'texting')

  app.post('/twilio/:locationId', async (c) => {
    const admitted = await admit(c)
    if (admitted instanceof Response) return admitted
    const { locationId: loc, params } = admitted

    const sid = params.get('MessageSid')
    const rawFrom = params.get('From')
    const to = params.get('To')
    if (!sid || !rawFrom || !to) return c.json({ ok: true, ignored: true })
    const from = normalizePhone(rawFrom)
    if (!/\d/.test(from)) return c.json({ ok: true, ignored: true })

    const body = params.get('Body') ?? ''
    const mediaCount = Math.min(Number(params.get('NumMedia') ?? '0') || 0, 10)
    const attachments: { url: string; contentType: string | null }[] = []
    for (let i = 0; i < mediaCount; i++) {
      const url = params.get(`MediaUrl${i}`)
      // Only Twilio's own https media addresses are kept; anything else is dropped.
      if (url && /^https:\/\/[a-z0-9.-]+\.twilio\.com\//i.test(url)) {
        attachments.push({ url, contentType: params.get(`MediaContentType${i}`) })
      }
    }

    const name = params.get('ProfileName') || undefined
    const { contact, created } = await new ContactsRepo(deps.db, loc).upsertByMatchReporting({ name, phone: from }, 'twilio-sms')
    const conversation = await new ConversationsRepo(deps.db, loc).upsertByExternal({
      provider: 'twilio',
      externalId: smsThreadKey(from, normalizePhone(to)),
      contactId: contact.id,
      channel: 'sms',
    })
    // STOP or START alone changes the text opt-out, saved with the message (workflows/opt-outs/CONTEXT.md).
    const keyword = optKeyword(body)
    const message = await new MessagesRepo(deps.db, loc).insertInbound({
      conversationId: conversation.id,
      contactId: contact.id,
      channel: 'sms',
      provider: 'twilio',
      externalId: sid,
      body,
      attachments,
      textOptChange: keyword ? { change: keyword, phone: from } : undefined,
    })
    if (!message) return c.text(EMPTY_TWIML, 200, { 'content-type': 'text/xml' })

    if (created) {
      await deps.dispatch?.({
        locationId: loc,
        triggerType: 'contact_created',
        contactId: contact.id,
        eventKey: eventKey('contact_created', 'contact', contact.id),
      })
    }
    // HELP or INFO gets the location's help reply straight back in the answer to Twilio (no separate send, no fee). The
    // team still sees the message, but the assistant does not also draft a reply to it.
    // A number that texted STOP cannot be texted, so it gets no reply and no saved reply either.
    const help = !keyword && isHelpKeyword(body)
    let helpText: string | null = null
    if (help && !(await textsBlocked(deps.db, loc, contact.id))) {
      try {
        helpText = helpReply(await complianceFor(deps.db, loc))
        await new MessagesRepo(deps.db, loc).insertOutbound({
          conversationId: conversation.id,
          contactId: contact.id,
          channel: 'sms',
          body: helpText,
          authorType: 'system',
          authorId: null,
          status: 'sent',
          provider: 'twilio',
          externalId: null,
        })
      } catch (err) {
        // The customer's HELP is already saved, so Twilio's retry would find it a duplicate: answer now, log the rest.
        console.error('help reply bookkeeping failed', err instanceof Error ? err.message : 'unknown error')
        helpText = helpText ?? helpReply({ helpMessage: null, locationName: 'This business' })
      }
    }
    // A STOP or START is answered by no one: no assistant draft, no "inbound message" automation.
    if (!keyword && !help && deps.onInbound) {
      await deps.onInbound({
        locationId: loc,
        conversationId: conversation.id,
        contactId: contact.id,
        messageId: message.id,
        contactName: contact.name ?? name,
        preview: body || (attachments.length ? '[picture or file]' : ''),
      })
    }
    if (helpText) {
      const esc = helpText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      return c.text(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc}</Message></Response>`, 200, { 'content-type': 'text/xml' })
    }
    return c.text(EMPTY_TWIML, 200, { 'content-type': 'text/xml' })
  })

  app.post('/twilio/:locationId/status', async (c) => {
    const admitted = await admit(c)
    if (admitted instanceof Response) return admitted
    const { locationId: loc, params } = admitted
    const sid = params.get('MessageSid') ?? params.get('SmsSid')
    const status = params.get('MessageStatus') ?? params.get('SmsStatus')
    if (!sid || !status) return c.json({ ok: true, ignored: true })
    const code = params.get('ErrorCode')
    const word = status.toLowerCase()
    const d = await new MessagesRepo(deps.db, loc).recordDelivery('twilio', sid, word, code ? `twilio ${code}` : null)
    const found = d.found
    // A text the carrier could not deliver starts "Text not delivered" automations once, keyed by the message.
    // A text the carrier could not deliver starts "Text not delivered" automations. The key is the message, so a repeat
    // starts nothing new. Because an automation that texts again to a number that cannot receive would fail again and
    // again, a contact starts at most one such run a day.
    if (d.found && (word === 'undelivered' || word === 'failed') && d.messageId && d.contactId) {
      const recent = await deps.db.query(
        `SELECT 1 FROM workflow_runs WHERE location_id = $1 AND contact_id = $2 AND trigger_type = 'text_failed'
            AND event_key <> $3 AND started_at > now() - interval '24 hours' LIMIT 1`,
        [loc, d.contactId, eventKey('text_failed', 'message', d.messageId)],
      )
      if (recent.length === 0) {
        await deps.dispatch?.({
          locationId: loc,
          triggerType: 'text_failed',
          contactId: d.contactId,
          eventKey: eventKey('text_failed', 'message', d.messageId),
        })
      }
    }
    // Not found yet can mean the callback beat our own save of the message id: ask Twilio to try again.
    if (!found) return c.json({ ok: false, found }, 503)
    return c.json({ ok: true, found })
  })

  return app
}

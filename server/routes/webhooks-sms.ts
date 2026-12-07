import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { normalizePhone } from '../lib/contact-match'
import { eventKey } from '../lib/event-key'
import { optKeyword } from '../lib/opt-out-keywords'
import { phoneFeatureOn } from '../lib/phone-settings'
import { resolveTwilioAccount } from '../lib/sending/twilio-account'
import { deliveredUrl, verifyTwilioSignature } from '../lib/twilio-signature'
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

  /** Everything the two routes share, or the response to send instead. */
  async function admit(c: Context<AppEnv>): Promise<{ locationId: string; params: URLSearchParams; number: string | null } | Response> {
    const locationId = c.req.param('locationId') ?? ''
    const rawBody = await c.req.text()
    if (!(await phoneFeatureOn(deps.db, locationId, 'texting'))) return c.json({ error: 'not found' }, 404)
    const account = await resolveTwilioAccount(deps.db, locationId)
    if (!account.ok) return c.json({ error: 'not found' }, 404)
    const ok = verifyTwilioSignature({
      authToken: account.authToken,
      url: deliveredUrl(c),
      rawBody,
      signature: c.req.header('x-twilio-signature'),
    })
    if (!ok) return c.json({ error: 'invalid signature' }, 401)
    const params = new URLSearchParams(rawBody)
    // A different Twilio account that happens to share a token can never write into this location.
    if (params.get('AccountSid') !== account.accountSid) return c.json({ error: 'wrong account' }, 403)
    return { locationId, params, number: account.number }
  }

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
    // A STOP or START is answered by no one: no assistant draft, no "inbound message" automation.
    if (!keyword && deps.onInbound) {
      await deps.onInbound({
        locationId: loc,
        conversationId: conversation.id,
        contactId: contact.id,
        messageId: message.id,
        contactName: contact.name ?? name,
        preview: body || (attachments.length ? '[picture or file]' : ''),
      })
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
    const found = await new MessagesRepo(deps.db, loc).recordDelivery('twilio', sid, status.toLowerCase(), code ? `twilio ${code}` : null)
    // Not found yet can mean the callback beat our own save of the message id: ask Twilio to try again.
    if (!found) return c.json({ ok: false, found }, 503)
    return c.json({ ok: true, found })
  })

  return app
}

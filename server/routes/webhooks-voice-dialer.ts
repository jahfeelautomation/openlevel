import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { type OnCallWords, recordFinishedCall } from '../lib/call-triggers'
import { beforeTheyJoin, callWordsUrl, inboundSettings } from '../lib/inbound-calls'
import { OP_IDENTITY, operatorForIdentity, whoMayDial } from '../lib/dialer'
import { normalizePhone } from '../lib/contact-match'
import { publicOrigin } from '../lib/public-origin'
import { agentLegTwiml, type DialerClient, createDialerClient } from '../lib/twilio-conference'
import { admitTwilio } from '../lib/twilio-webhook'
import { twilioCallEvent } from '../lib/voice/twilio-voice-adapter'
import type { Notify } from '../notifications/people-alerts'
import { CallsRepo } from '../repos/calls-repo'

const REF = /^[A-Za-z0-9_-]{10,40}$/
const refuse = (c: { text: (b: string, s: 200, h: Record<string, string>) => Response }, say: string) =>
  c.text(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${say}</Say><Hangup/></Response>`, 200, { 'content-type': 'text/xml' })

export interface DialerWebhookDeps {
  db: Database
  dispatch?: WorkflowDispatch
  notify?: Notify
  onCallWords?: OnCallWords
  dialerClient?: (cfg: { accountSid: string; authToken: string }) => DialerClient
}

/**
 * Twilio's "TwiML app" voice URL for a location's dialer (workflows/dialer/CONTEXT.md). Twilio calls it when a signed-in
 * team member's browser or phone app dials. Public, signed, and 404 until the location's Dialer switch is on. It checks
 * that the caller is a team member allowed to dial, rings the customer from the person's caller id into a conference,
 * and puts the person in the same conference.
 *
 *   POST /twilio/:locationId          a person dials
 *   POST /twilio/:locationId/status   how the customer's side of that call ended
 */
export function dialerWebhookRoute(deps: DialerWebhookDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const client = deps.dialerClient ?? ((cfg) => createDialerClient(cfg))

  app.post('/twilio/:locationId', async (c) => {
    const a = await admitTwilio(c, deps.db, 'dialer')
    if (a instanceof Response) return a
    const identity = (a.params.get('From') ?? a.params.get('Caller') ?? '').replace(/^client:/, '')
    const to = a.params.get('To') ?? ''
    const ref = a.params.get('ref') ?? ''
    if (!OP_IDENTITY.test(identity) || !/^\+\d{8,15}$/.test(to) || !REF.test(ref)) return refuse(c, 'That call could not be placed.')

    const operatorId = await operatorForIdentity(deps.db, a.locationId, identity)
    if (!operatorId) return refuse(c, 'That call could not be placed.')
    const who = await whoMayDial(deps.db, a.locationId, operatorId)
    if (!who.ok || !who.callerId) return refuse(c, 'That call could not be placed.')

    // Save the call first, under the browser's own reference, so hold and transfer can find it and a repeated request
    // for the same reference rings nobody twice.
    const customer = normalizePhone(to)
    const contact = (await deps.db.query<{ id: string }>('SELECT id FROM contacts WHERE location_id=$1 AND archived_at IS NULL AND $2::text = ANY(phones) ORDER BY created_at, id LIMIT 1', [a.locationId, customer]))[0]
    const claimed = await deps.db.query<{ id: string }>(
      `INSERT INTO calls (id, location_id, contact_id, direction, from_number, to_number, status, provider, placed_by)
       VALUES ($1,$2,$3,'outbound',$4,$5,'ringing','twilio',$6) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [ref, a.locationId, contact?.id ?? null, who.callerId, customer, operatorId],
    )
    const room = `ol-${a.locationId}-${ref}`
    if (claimed.length === 0) {
      // A repeat of a reference: only the same person, same location, on a call that really started, rejoins.
      const prior = (await deps.db.query<{ external_id: string | null; status: string }>(
        "SELECT external_id, status FROM calls WHERE location_id=$1 AND id=$2 AND placed_by=$3 AND provider='twilio'", [a.locationId, ref, operatorId]))[0]
      const live = prior && prior.external_id && !['failed', 'completed', 'canceled', 'cancelled', 'busy', 'no-answer'].includes(prior.status)
      return live ? c.text(agentLegTwiml(room), 200, { 'content-type': 'text/xml' }) : refuse(c, 'That call could not be placed.')
    }

    const settings = await inboundSettings(deps.db, a.locationId)
    const first = beforeTheyJoin(settings, callWordsUrl(publicOrigin(c), a.locationId))
    try {
      const leg = await client({ accountSid: a.accountSid, authToken: a.authToken }).startCustomerLeg({
        to: customer, from: who.callerId, room,
        statusCallback: `${publicOrigin(c)}/api/public/voice/dialer/twilio/${a.locationId}/status`,
        ...(first && { first }),
      })
      await deps.db.query('UPDATE calls SET external_id=$3 WHERE location_id=$1 AND id=$2', [a.locationId, ref, leg.sid])
    } catch {
      await deps.db.query("UPDATE calls SET status='failed' WHERE location_id=$1 AND id=$2", [a.locationId, ref])
      return refuse(c, 'That call could not be placed.')
    }
    return c.text(agentLegTwiml(room), 200, { 'content-type': 'text/xml' })
  })

  // Signed like the rest, but open even with the switch off, so a call that was going when it was turned off still ends.
  app.post('/twilio/:locationId/status', async (c) => {
    const a = await admitTwilio(c, deps.db, async () => true)
    if (a instanceof Response) return a
    const event = twilioCallEvent(a.params.toString())
    if (event.type !== 'call_update') return c.json({ ok: true, ignored: true })
    const { call } = await new CallsRepo(deps.db, a.locationId).upsertExternal({
      provider: 'twilio',
      externalId: event.externalId,
      direction: event.direction,
      status: event.status,
      fromNumber: event.from,
      toNumber: event.to,
      durationSeconds: event.durationSeconds,
    })
    await recordFinishedCall(deps.db, a.locationId, call.id, deps.dispatch, deps.notify, deps.onCallWords)
    return c.json({ ok: true })
  })

  return app
}

import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { identityFor, pushCredentialFor, resolveDialerAccount, whoMayDial } from '../lib/dialer'
import { type DialerClient, createDialerClient } from '../lib/twilio-conference'
import { voiceAccessToken } from '../lib/twilio-voice-token'

const REF = /^[A-Za-z0-9_-]{10,40}$/
const holdSchema = z.object({ on: z.boolean() })
const ringingSchema = z.object({ on: z.boolean() })
const tokenSchema = z.object({ platform: z.enum(['ios', 'android']).optional() })
const transferSchema = z.object({ to: z.string().trim().regex(/^\+\d{8,15}$/) })

export interface DialerDeps {
  db: Database
  /** Injectable for tests: the clock and the Twilio conference client. */
  now?: () => Date
  dialerClient?: (cfg: { accountSid: string; authToken: string }) => DialerClient
}

/**
 * The browser and mobile dialer for the signed-in team member (workflows/dialer/CONTEXT.md). Mounted behind
 * operatorAuth + locationAccess. Everything needs the location's Dialer switch, and the AI agents login only when the
 * location lets the assistant call.
 *
 *   POST /token                    a one-hour Twilio access token for this person and a caller id
 *                                  (a phone app sends its platform, and may then be rung as well)
 *   GET, PUT /ringing              whether calls to this location ring this person's app; each person's own choice
 *   GET  /calls/:ref               whether the customer has answered a call this person placed
 *   POST /calls/:ref/hold          hold or resume the customer on a call this person placed
 *   POST /calls/:ref/transfer      bring a third number in and let this person leave
 */
export function dialerRoute(deps: DialerDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const now = deps.now ?? (() => new Date())
  const client = deps.dialerClient ?? ((cfg) => createDialerClient(cfg))

  app.post('/token', async (c) => {
    const loc = c.get('locationId')
    const who = await whoMayDial(deps.db, loc, c.get('operatorId'))
    if (!who.ok) return c.json({ error: who.error }, who.status)
    const account = await resolveDialerAccount(deps.db, loc)
    if (!account.ok) return c.json({ error: `The dialer is not set up: ${account.reason}.` }, 409)
    if (!who.callerId) return c.json({ error: 'The dialer is not set up: no number to call from.' }, 409)
    const asked = tokenSchema.safeParse(await c.req.json().catch(() => ({})))
    const pushCredentialSid = await pushCredentialFor(deps.db, loc, account.slug, asked.success ? asked.data.platform : undefined)
    const { token, expiresAt } = voiceAccessToken({
      accountSid: account.accountSid, apiKeySid: account.apiKeySid, apiKeySecret: account.apiKeySecret,
      twimlAppSid: account.twimlAppSid, identity: identityFor(who.operatorId), pushCredentialSid, now: now(),
    })
    return c.json({ token, identity: identityFor(who.operatorId), callerId: who.callerId, expiresAt: expiresAt.toISOString(), canRing: !!pushCredentialSid })
  })

  app.get('/ringing', async (c) => {
    const [row] = await deps.db.query<{ rings_app: boolean }>('SELECT rings_app FROM operator_locations WHERE operator_id=$1 AND location_id=$2', [c.get('operatorId'), c.get('locationId')])
    return c.json({ on: !!row?.rings_app })
  })

  app.put('/ringing', zValidator('json', ringingSchema), async (c) => {
    const { on } = c.req.valid('json')
    // Turning it on needs the same permission as calling. Turning it off is always allowed.
    if (on) {
      const who = await whoMayDial(deps.db, c.get('locationId'), c.get('operatorId'))
      if (!who.ok) return c.json({ error: who.error }, who.status)
    }
    const changed = await deps.db.query(
      `UPDATE operator_locations ol SET rings_app = $3 FROM operators o
        WHERE o.id = ol.operator_id AND ol.operator_id = $1 AND ol.location_id = $2 AND (NOT $3 OR o.role <> 'agent') RETURNING ol.operator_id`,
      [c.get('operatorId'), c.get('locationId'), on],
    )
    return changed.length ? c.json({ on }) : c.json({ error: 'Calls can only ring a person on this team.' }, 403)
  })

  /** The call this person placed, with the customer's leg, or the response to send instead. */
  async function ownCall(c: import('hono').Context<AppEnv>) {
    const loc = c.get('locationId')
    const who = await whoMayDial(deps.db, loc, c.get('operatorId'))
    if (!who.ok) return c.json({ error: who.error }, who.status)
    const ref = c.req.param('ref') ?? ''
    if (!REF.test(ref)) return c.json({ error: 'not found' }, 404)
    const [row] = await deps.db.query<{ external_id: string | null; from_number: string | null; placed_by: string | null; status: string }>(
      "SELECT external_id, from_number, placed_by, status FROM calls WHERE location_id=$1 AND id=$2 AND provider='twilio' AND direction='outbound'",
      [loc, ref],
    )
    if (!row || row.placed_by !== who.operatorId) return c.json({ error: 'not found' }, 404)
    if (!row.external_id || ['completed', 'failed', 'busy', 'no-answer', 'canceled', 'cancelled'].includes(row.status)) return c.json({ error: 'That call is not in progress.' }, 409)
    const account = await resolveDialerAccount(deps.db, loc)
    if (!account.ok) return c.json({ error: `The dialer is not set up: ${account.reason}.` }, 409)
    return { loc, ref, row: { ...row, external_id: row.external_id }, twilio: client({ accountSid: account.accountSid, authToken: account.authToken }) }
  }
  const failed = (c: import('hono').Context<AppEnv>) => c.json({ error: 'Twilio could not do that. The call may have ended.' }, 502)

  // The person joins the room before the customer picks up, so their own side being connected says nothing about it.
  app.get('/calls/:ref', async (c) => {
    const own = await ownCall(c)
    if (own instanceof Response) return own
    try {
      const status = await own.twilio.callStatus(own.row.external_id)
      return c.json({ status, answered: status === 'in-progress' })
    } catch { return failed(c) }
  })

  app.post('/calls/:ref/hold', zValidator('json', holdSchema), async (c) => {
    const own = await ownCall(c)
    if (own instanceof Response) return own
    try { await own.twilio.hold(`ol-${c.get('locationId')}-${own.ref}`, own.row.external_id, c.req.valid('json').on) } catch { return failed(c) }
    return c.json({ ok: true })
  })

  app.post('/calls/:ref/transfer', zValidator('json', transferSchema), async (c) => {
    const own = await ownCall(c)
    if (own instanceof Response) return own
    if (!own.row.from_number) return c.json({ error: 'No number to transfer from.' }, 409)
    try { await own.twilio.transfer(`ol-${c.get('locationId')}-${own.ref}`, own.row.external_id, c.req.valid('json').to, own.row.from_number) } catch { return failed(c) }
    return c.json({ ok: true })
  })

  return app
}

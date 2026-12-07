import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { normalizePhone } from '../lib/contact-match'
import { phoneFeatureOn } from '../lib/phone-settings'
import { publicOrigin } from '../lib/public-origin'
import { resolveTwilioAccount } from '../lib/sending/twilio-account'
import { ProviderError } from '../lib/provider-call'
import { type TwilioNumbers, createTwilioNumbers } from '../lib/twilio-numbers'
import { OperatorsRepo } from '../repos/operators-repo'

const E164 = z.string().trim().regex(/^\+\d{8,15}$/, 'a number like +15551234567')
const buySchema = z.object({ number: E164, confirm: z.string() })
const connectSchema = z.object({ confirm: z.string() })
const patchSchema = z.object({ label: z.string().trim().max(80).nullable().optional(), operatorId: z.string().trim().min(1).nullable().optional() })
const portDraftSchema = z.object({
  numbers: z.array(E164).min(1).max(100),
  customerName: z.string().trim().min(1).max(200),
  customerType: z.enum(['Business', 'Individual']),
  carrierName: z.string().trim().max(200).optional(),
  notificationEmails: z.array(z.string().email()).min(1).max(5),
  targetPortInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().trim().max(1000).optional(),
})
const portStatusSchema = z.object({ status: z.enum(['in_review', 'completed', 'rejected', 'canceled']), note: z.string().trim().max(1000).optional() })
const portSubmitSchema = z.object({
  confirm: z.string(),
  losingCarrierAccountNumber: z.string().trim().min(1).max(100),
  losingCarrierPin: z.string().trim().max(100).optional(),
})

export interface PhoneNumbersDeps {
  db: Database
  /** Injectable for tests: the Twilio number client. */
  numbersClient?: (cfg: { accountSid: string; authToken: string }) => TwilioNumbers
}

interface NumberRow { id: string; e164: string; twilio_sid: string | null; label: string | null; operator_id: string | null; source: string; created_at: string }

/**
 * A location's phone numbers and port requests (workflows/phone-numbers/CONTEXT.md). Mounted behind operatorAuth +
 * locationAccess. Reading is free. Every change needs an owner (not the agents login) and the Numbers switch, and each
 * thing that costs money or changes a live number also needs its confirmation text typed exactly.
 */
export function phoneNumbersRoute(deps: PhoneNumbersDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const client = deps.numbersClient ?? ((cfg) => createTwilioNumbers(cfg))

  /** The operator when they are an owner, else the response to send. */
  async function owner(c: Context<AppEnv>) {
    const id = c.get('operatorId')
    const op = id ? await new OperatorsRepo(deps.db).getById(id) : undefined
    if (op?.role !== 'owner') return c.json({ error: 'Only an owner can do this.' }, 403)
    return op
  }
  /** The owner plus a Twilio client, with the Numbers switch on. */
  async function gate(c: Context<AppEnv>) {
    const op = await owner(c)
    if (op instanceof Response) return op
    const loc = c.get('locationId')
    if (!(await phoneFeatureOn(deps.db, loc, 'numbers'))) return c.json({ error: 'Number management is switched off for this location.' }, 403)
    const account = await resolveTwilioAccount(deps.db, loc)
    if (!account.ok) return c.json({ error: `Twilio is not set up: ${account.reason}` }, 409)
    return { op, loc, account, twilio: client({ accountSid: account.accountSid, authToken: account.authToken }) }
  }
  /** Never echoes the error text: a plain sentence and, when Twilio gave one, its status code. */
  const providerFailed = (c: Context<AppEnv>, err: unknown) =>
    c.json({ error: `Twilio did not accept that${err instanceof ProviderError ? ` (status ${err.status})` : ''}.` }, 502)

  app.get('/', async (c) => {
    const rows = await deps.db.query<NumberRow>('SELECT id, e164, twilio_sid, label, operator_id, source, created_at FROM phone_numbers WHERE location_id=$1 ORDER BY created_at, e164', [c.get('locationId')])
    return c.json({ numbers: rows })
  })

  // Copies the account's own numbers into the list. Free, read-only at Twilio; the only write is OpenLevel's own row.
  app.post('/sync', async (c) => {
    const g = await gate(c)
    if (g instanceof Response) return g
    let owned
    try { owned = await g.twilio.listOwned() } catch (err) { return providerFailed(c, err) }
    for (const n of owned) {
      await deps.db.query(
        `INSERT INTO phone_numbers (id, location_id, e164, twilio_sid, label, source) VALUES ($1,$2,$3,$4,$5,'synced')
         ON CONFLICT (location_id, e164) DO UPDATE SET twilio_sid = EXCLUDED.twilio_sid`,
        [nanoid(), g.loc, normalizePhone(n.e164), n.sid, n.friendlyName],
      )
    }
    const rows = await deps.db.query<NumberRow>('SELECT id, e164, twilio_sid, label, operator_id, source, created_at FROM phone_numbers WHERE location_id=$1 ORDER BY created_at, e164', [g.loc])
    return c.json({ ok: true, numbers: rows })
  })

  app.get('/available', async (c) => {
    const g = await gate(c)
    if (g instanceof Response) return g
    const country = (c.req.query('country') ?? 'US').toUpperCase()
    if (!/^[A-Z]{2}$/.test(country)) return c.json({ error: 'country is two letters' }, 400)
    try {
      return c.json({ numbers: await g.twilio.searchAvailable({ country, areaCode: c.req.query('areaCode') || undefined, contains: c.req.query('contains') || undefined }) })
    } catch (err) { return providerFailed(c, err) }
  })

  // SPENDS MONEY. Needs an owner, the Numbers switch, and the exact text "BUY <number>".
  app.post('/buy', zValidator('json', buySchema), async (c) => {
    const g = await gate(c)
    if (g instanceof Response) return g
    const { number: raw, confirm } = c.req.valid('json')
    const number = normalizePhone(raw)
    if (confirm !== `BUY ${raw}`) return c.json({ error: `Type BUY ${number} to confirm. This buys the number and Twilio charges for it.` }, 400)
    const have = await deps.db.query('SELECT 1 FROM phone_numbers WHERE location_id=$1 AND e164=$2', [g.loc, number])
    if (have.length) return c.json({ error: 'This location already has that number.' }, 409)
    let bought
    try { bought = await g.twilio.buy(number) } catch (err) { return providerFailed(c, err) }
    const id = nanoid()
    // If the number was already synced, the purchase just gives it its Twilio id: a retry after a failed save is safe.
    await deps.db.query(
      `INSERT INTO phone_numbers (id, location_id, e164, twilio_sid, label, source) VALUES ($1,$2,$3,$4,$5,'bought')
       ON CONFLICT (location_id, e164) DO UPDATE SET twilio_sid = EXCLUDED.twilio_sid`,
      [id, g.loc, number, bought.sid, bought.friendlyName],
    )
    return c.json({ ok: true, id, e164: number }, 201)
  })

  app.get('/ports', async (c) => {
    const rows = await deps.db.query('SELECT id, numbers, status, details, twilio_sid, note, created_at, updated_at FROM port_requests WHERE location_id=$1 ORDER BY created_at DESC', [c.get('locationId')])
    return c.json({ ports: rows })
  })

  app.post('/ports', zValidator('json', portDraftSchema), async (c) => {
    const op = await owner(c)
    if (op instanceof Response) return op
    const { numbers, note, ...details } = c.req.valid('json')
    const id = nanoid()
    await deps.db.query('INSERT INTO port_requests (id, location_id, numbers, details, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, c.get('locationId'), JSON.stringify(numbers), JSON.stringify(details), note ?? null, op.id])
    return c.json({ ok: true, id }, 201)
  })

  // Start the port at Twilio. Needs an owner, the Numbers switch, "SUBMIT PORT", and a draft. The carrier account number
  // and PIN go to Twilio and are never saved.
  app.post('/ports/:id/submit', zValidator('json', portSubmitSchema), async (c) => {
    const g = await gate(c)
    if (g instanceof Response) return g
    const body = c.req.valid('json')
    if (body.confirm !== 'SUBMIT PORT') return c.json({ error: 'Type SUBMIT PORT to confirm. This sends the request to the carrier.' }, 400)
    const [row] = await deps.db.query<{ numbers: string[]; details: Record<string, any>; status: string }>('SELECT numbers, details, status FROM port_requests WHERE location_id=$1 AND id=$2', [g.loc, c.req.param('id')])
    if (!row) return c.json({ error: 'not found' }, 404)
    if (row.status !== 'draft') return c.json({ error: 'Only a draft can be submitted.' }, 409)
    // Claim it before calling Twilio, so a double click or retry can never submit twice.
    const claimed = await deps.db.query("UPDATE port_requests SET status='submitted', updated_at=now() WHERE location_id=$1 AND id=$2 AND status='draft' RETURNING id", [g.loc, c.req.param('id')])
    if (!claimed.length) return c.json({ error: 'Only a draft can be submitted.' }, 409)
    let sid: string
    try {
      ;({ sid } = await g.twilio.submitPort({
        numbers: row.numbers,
        customerName: row.details.customerName,
        customerType: row.details.customerType,
        notificationEmails: row.details.notificationEmails,
        targetPortInDate: row.details.targetPortInDate,
        losingCarrierAccountNumber: body.losingCarrierAccountNumber,
        losingCarrierPin: body.losingCarrierPin,
      }))
    } catch (err) {
      // Only an answer that proves Twilio did not take the request puts it back to a draft. Anything else (a timeout, a
      // network error, a 5xx) may have started the port, so it stays submitted for a person to check, never resubmitted.
      const refused = err instanceof ProviderError && [400, 401, 403, 404, 413, 422, 429].includes(err.status)
      const note = refused
        ? 'The last submit was refused by Twilio. Nothing was started.'
        : 'Twilio did not answer clearly. Check the Twilio console before submitting again.'
      await deps.db.query('UPDATE port_requests SET status=$3, note=$4, updated_at=now() WHERE location_id=$1 AND id=$2', [g.loc, c.req.param('id'), refused ? 'draft' : 'submitted', note])
      return providerFailed(c, err)
    }
    await deps.db.query('UPDATE port_requests SET twilio_sid=$3, updated_at=now() WHERE location_id=$1 AND id=$2', [g.loc, c.req.param('id'), sid])
    return c.json({ ok: true, twilioSid: sid, unverified: 'The port request format is not yet proven against a real port. Check it in the Twilio console.' })
  })

  // Manual tracking of a submitted port: a person records what the carrier told them.
  app.patch('/ports/:id', zValidator('json', portStatusSchema), async (c) => {
    const op = await owner(c)
    if (op instanceof Response) return op
    const { status, note } = c.req.valid('json')
    const rows = await deps.db.query("UPDATE port_requests SET status=$3, note=COALESCE($4, note), updated_at=now() WHERE location_id=$1 AND id=$2 AND status <> 'draft' RETURNING id", [c.get('locationId'), c.req.param('id'), status, note ?? null])
    return rows.length ? c.json({ ok: true }) : c.json({ error: 'Only a submitted request can be updated.' }, 409)
  })

  // Name a number and say which team member it belongs to. Local only: nothing changes at Twilio.
  app.patch('/:id', zValidator('json', patchSchema), async (c) => {
    const op = await owner(c)
    if (op instanceof Response) return op
    const loc = c.get('locationId')
    const { label, operatorId } = c.req.valid('json')
    if (operatorId) {
      const member = await deps.db.query('SELECT 1 FROM operator_locations WHERE operator_id=$1 AND location_id=$2', [operatorId, loc])
      if (!member.length) return c.json({ error: 'That person is not on this location\'s team.' }, 422)
    }
    const rows = await deps.db.query<NumberRow>(
      `UPDATE phone_numbers SET label = CASE WHEN $3::boolean THEN $4 ELSE label END,
                                operator_id = CASE WHEN $5::boolean THEN $6 ELSE operator_id END
        WHERE location_id=$1 AND id=$2 RETURNING id, e164, twilio_sid, label, operator_id, source, created_at`,
      [loc, c.req.param('id'), label !== undefined, label ?? null, operatorId !== undefined, operatorId ?? null],
    )
    return rows[0] ? c.json({ ok: true, number: rows[0] }) : c.json({ error: 'not found' }, 404)
  })

  // Points the number's webhooks at OpenLevel. Changes a live number, so it needs the exact text "CONNECT <number>".
  app.post('/:id/connect', zValidator('json', connectSchema), async (c) => {
    const g = await gate(c)
    if (g instanceof Response) return g
    const [row] = await deps.db.query<{ e164: string; twilio_sid: string | null }>('SELECT e164, twilio_sid FROM phone_numbers WHERE location_id=$1 AND id=$2', [g.loc, c.req.param('id')])
    if (!row) return c.json({ error: 'not found' }, 404)
    if (c.req.valid('json').confirm !== `CONNECT ${row.e164}`) return c.json({ error: `Type CONNECT ${row.e164} to confirm. This points that number's calls and texts at OpenLevel.` }, 400)
    if (!row.twilio_sid) return c.json({ error: 'Sync numbers first: this number has no Twilio id.' }, 409)
    const origin = publicOrigin(c)
    try {
      await g.twilio.connectWebhooks(row.twilio_sid, {
        voiceUrl: `${origin}/api/public/voice/inbound/twilio/${g.loc}`,
        smsUrl: `${origin}/api/public/sms/twilio/${g.loc}`,
        callStatusUrl: `${origin}/api/public/voice/webhook/twilio/${g.loc}`,
      })
    } catch (err) { return providerFailed(c, err) }
    return c.json({ ok: true })
  })

  return app
}

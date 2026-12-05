import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import type { PaymentProvider } from '../lib/payments/provider'
import { createSquareAdapter } from '../lib/payments/square-adapter'
import { createStripeAdapter } from '../lib/payments/stripe-adapter'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { invoicesRoute } from './invoices'
import { paymentsWebhookRoute } from './webhooks-payments'
import { workflowsRoute } from './workflows'

// Rules 25 to 28 in workflows/automation-start/CONTEXT.md: a "Payment received" automation
// starts once when an invoice is marked paid, whether a person recorded the payment or code
// applied a Stripe or Square payment. The invoice is the key, because a paid invoice never
// opens again. Real routes, real adapters and real SQL (PGlite); every key here is made up.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const OTHER = 'loc_other'
const SIGNING = 'made-up-signing-value'
const ITEMS = [{ description: 'Inspection', quantity: 1, unit_amount: 25000 }]

type ProviderName = 'stripe' | 'square'
type Row = Record<string, unknown>

const open: PGlite[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup(providerName: ProviderName = 'stripe') {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query(
    `INSERT INTO locations (id, name, slug, settings) VALUES
       ($1,'Test','paytest','{"payments":{"provider":"stripe"}}'), ($2,'Other','other','{}')`,
    [LOC, OTHER],
  )
  for (const loc of [LOC, OTHER]) {
    await db.query("INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Maya Price')", [`c-${loc}`, loc])
  }

  // A "Payment received" automation that tags whoever it runs for.
  const automation = async (loc: string, mark: string, status: 'live' | 'draft' = 'live') => {
    const wf = await new WorkflowsRepo(db, loc).create({ name: mark, triggerType: 'payment_received' })
    if (status === 'live') await new WorkflowsRepo(db, loc).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, loc).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: mark } }])
    return wf
  }
  const thanks = await automation(LOC, 'paid-thanks')
  await automation(LOC, 'draft-thanks', 'draft')
  await automation(OTHER, 'other-thanks')

  const events: WorkflowEvent[] = []
  let failNext = 0
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    if (failNext > 0) {
      failNext--
      throw new Error('queue unavailable')
    }
    await dispatchWorkflowEvent({ db }, e)
  }

  const provider: PaymentProvider =
    providerName === 'stripe'
      ? createStripeAdapter({ secretKey: 'made-up', webhookSecret: SIGNING, fetchImpl: noFetch })
      : createSquareAdapter({
          accessToken: 'made-up',
          webhookSignatureKey: SIGNING,
          squareLocationId: 'sq-location',
          fetchImpl: noFetch,
        })
  const resolvePayments = async () => ({ ok: true as const, provider })

  const app = new Hono<AppEnv>()
  app.onError((_err, c) => c.json({ error: 'server error' }, 500))
  app.route('/pay', paymentsWebhookRoute({ db, resolvePayments, dispatch }))
  app.use('/loc/:loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', c.req.param('loc'))
    await next()
  })
  app.route('/loc/:loc/invoices', invoicesRoute({ db, resolvePayments, dispatch }))
  app.route('/loc/:loc/workflows', workflowsRoute({ db }))

  const call = (method: string, path: string, body?: unknown, loc = LOC) =>
    app.request(`/loc/${loc}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  const addInvoice = async (over: Row = {}, loc = LOC) => {
    const row: Row = { id: 'inv1', status: 'sent', contact_id: `c-${loc}`, ...over }
    await db.query(
      `INSERT INTO invoices (id, location_id, contact_id, number, status, currency, items)
       VALUES ($1,$2,$3,$4,$5,'usd',$6)`,
      [row.id, loc, row.contact_id, `INV-${String(row.id)}`, row.status, JSON.stringify(ITEMS)],
    )
  }

  return {
    db,
    app,
    events,
    thanks,
    call,
    addInvoice,
    failNextDispatch: () => {
      failNext = 1
    },
    record: (id = 'inv1', loc = LOC) => call('POST', `/invoices/${id}/record-payment`, { method: 'cash' }, loc),
    deliver: (body: unknown, loc = LOC) => deliver(app, '/pay', providerName, body, loc),
  }
}

const noFetch = (async () => new Response('{}', { status: 500 })) as typeof fetch

/** Sign the body the way each processor does, then deliver it. */
function deliver(app: { request: Hono['request'] }, base: string, provider: ProviderName, body: unknown, loc: string, headersIn: Record<string, string> = {}) {
  const raw = JSON.stringify(body)
  const url = `http://localhost${base}/webhook/${provider}/${loc}`
  const headers: Record<string, string> = { 'content-type': 'application/json', ...headersIn }
  if (provider === 'stripe') {
    const t = Math.floor(Date.now() / 1000)
    headers['stripe-signature'] = `t=${t},v1=${createHmac('sha256', SIGNING).update(`${t}.${raw}`).digest('hex')}`
  } else {
    headers['x-square-hmacsha256-signature'] = createHmac('sha256', SIGNING).update(url + raw).digest('base64')
  }
  return app.request(url, { method: 'POST', headers, body: raw })
}

function stripeEvent(session: Row = {}) {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_paid',
        amount_total: 25000,
        currency: 'usd',
        payment_status: 'paid',
        metadata: { invoice_id: 'inv1' },
        ...session,
      },
    },
  }
}

function squareEvent() {
  return {
    type: 'payment.updated',
    data: {
      object: {
        payment: {
          id: 'sqpay_1',
          status: 'COMPLETED',
          order_id: 'order_1',
          amount_money: { amount: 25000, currency: 'USD' },
        },
      },
    },
  }
}

const runs = (db: PgliteDatabase) =>
  db.query<{ workflow_id: string; location_id: string; contact_id: string | null; event_key: string | null }>(
    "SELECT workflow_id, location_id, contact_id, event_key FROM workflow_runs WHERE trigger_type = 'payment_received' ORDER BY started_at",
  )

const tagged = async (db: PgliteDatabase, contactId: string) =>
  (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [contactId]))[0]?.tags ?? []

describe('rule 25: a "Payment received" automation needs nothing more to start', () => {
  test('it can be made, and switched to, with no setting', async () => {
    const t = await setup()
    const made = await t.call('POST', '/workflows', { name: 'Thank you', triggerType: 'payment_received' })
    expect(made.status).toBe(201)
    const tagWf = await t.call('POST', '/workflows', { name: 'Tagged', triggerType: 'tag_added', triggerConfig: { tag: 'x' } })
    const id = ((await tagWf.json()) as { workflow: { id: string } }).workflow.id
    expect((await t.call('PATCH', `/workflows/${id}`, { triggerType: 'payment_received' })).status).toBe(200)
  })
})

describe('rule 26: a payment a person records starts the automation once', () => {
  test("recording a payment starts the live automation once, for the invoice's contact, keyed by the invoice", async () => {
    const t = await setup()
    await t.addInvoice()
    expect((await t.record()).status).toBe(200)

    const started = await runs(t.db)
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({
      workflow_id: t.thanks.id,
      location_id: LOC,
      contact_id: `c-${LOC}`,
      event_key: 'payment_received:invoice:inv1',
    })
    expect(await tagged(t.db, `c-${LOC}`)).toEqual(['paid-thanks'])
  })

  test('recording it again is refused and starts nothing new, and two at once start it once', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.addInvoice({ id: 'inv2' })
    expect((await t.record()).status).toBe(200)
    expect((await t.record()).status).toBe(409)
    const both = await Promise.all([t.record('inv2'), t.record('inv2')])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await runs(t.db)).map((r) => r.event_key)).toEqual([
      'payment_received:invoice:inv1',
      'payment_received:invoice:inv2',
    ])
  })

  test('an invoice with no contact still starts the automation, with no contact', async () => {
    const t = await setup()
    await t.addInvoice({ contact_id: null })
    expect((await t.record()).status).toBe(200)
    const started = await runs(t.db)
    expect(started).toHaveLength(1)
    expect(started[0]!.contact_id).toBeNull()
  })

  test("a draft automation, or one in another location, starts nothing, and another location's invoice can't be recorded here", async () => {
    const t = await setup()
    await t.addInvoice({}, OTHER)
    expect((await t.record('inv1', LOC)).status).toBe(404)
    expect(await runs(t.db)).toHaveLength(0)
    expect((await t.record('inv1', OTHER)).status).toBe(200)
    const started = await runs(t.db)
    expect(started).toHaveLength(1)
    expect(started[0]!.location_id).toBe(OTHER)
    expect(await tagged(t.db, `c-${LOC}`)).toEqual([])
  })
})

describe('rule 27: a processor payment code applies starts the automation once', () => {
  test('a matching Stripe payment starts it once, and the same payment delivered again starts nothing new', async () => {
    const t = await setup('stripe')
    await t.addInvoice()
    expect((await t.deliver(stripeEvent())).status).toBe(200)
    expect((await t.deliver(stripeEvent())).status).toBe(200)
    const started = await runs(t.db)
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ contact_id: `c-${LOC}`, event_key: 'payment_received:invoice:inv1' })
  })

  test('a matching Square payment starts it once', async () => {
    const t = await setup('square')
    await t.addInvoice()
    await t.db.query(
      "INSERT INTO invoice_checkout_links (location_id, provider, external_id, invoice_id) VALUES ($1,'square','order_1','inv1')",
      [LOC],
    )
    expect((await t.deliver(squareEvent())).status).toBe(200)
    expect((await t.deliver(squareEvent())).status).toBe(200)
    expect(await runs(t.db)).toHaveLength(1)
  })

  test('a payment saved for a person to check starts nothing, and neither does one for an invoice already paid by hand', async () => {
    const t = await setup('stripe')
    await t.addInvoice()
    await t.addInvoice({ id: 'inv2' })
    const short = await t.deliver(stripeEvent({ amount_total: 100 }))
    expect(await short.json()).toMatchObject({ review: 'amount' })
    expect(await runs(t.db)).toHaveLength(0)

    expect((await t.record('inv2')).status).toBe(200)
    const late = await t.deliver(stripeEvent({ id: 'cs_late', metadata: { invoice_id: 'inv2' } }))
    expect(await late.json()).toMatchObject({ review: 'already_paid' })
    expect((await runs(t.db)).map((r) => r.event_key)).toEqual(['payment_received:invoice:inv2'])
  })

  test("if the automation can't be started, the processor's retry starts it, once", async () => {
    const t = await setup('stripe')
    await t.addInvoice()
    t.failNextDispatch()
    expect((await t.deliver(stripeEvent())).status).toBe(500)
    expect(await runs(t.db)).toHaveLength(0)
    expect((await t.deliver(stripeEvent())).status).toBe(200)
    expect((await t.deliver(stripeEvent())).status).toBe(200)
    expect(await runs(t.db)).toHaveLength(1)
  })
})

describe('rule 28: nothing else on an invoice starts it', () => {
  test('making, editing, sending and voiding invoices start nothing', async () => {
    const t = await setup()
    const made = await t.call('POST', '/invoices', { contactId: `c-${LOC}`, items: ITEMS })
    expect(made.status).toBe(201)
    const id = ((await made.json()) as { invoice: { id: string } }).invoice.id
    expect((await t.call('PATCH', `/invoices/${id}`, { notes: 'Thanks' })).status).toBe(200)
    expect((await t.call('POST', `/invoices/${id}/send`)).status).toBe(200)
    expect((await t.call('POST', `/invoices/${id}/void`)).status).toBe(200)
    expect(t.events).toHaveLength(0)
    expect(await runs(t.db)).toHaveLength(0)
  })
})

describe('the whole app hands the payment routes the automation starter', () => {
  test('a payment recorded in the web app and a Stripe payment each send the payment event', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.addInvoice({ id: 'inv2' })
    await t.db.query(
      "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
    )
    await t.db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [LOC])
    vi.stubEnv('PAYTEST_STRIPE_SECRET_KEY', 'made-up')
    vi.stubEnv('PAYTEST_STRIPE_WEBHOOK_SECRET', SIGNING)
    const sent: WorkflowEvent[] = []
    const app = createApp({
      db: t.db,
      sessionSecret: 'test-session',
      webhookSecret: 'test-webhook',
      secure: false,
      dispatch: async (e: WorkflowEvent) => {
        sent.push(e)
      },
    })
    const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, 'test-session')}`
    const web = await app.request(`/api/loc/${LOC}/invoices/inv1/record-payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ method: 'cash' }),
    })
    expect(web.status).toBe(200)
    const paid = await deliver(app, '/api/public/pay', 'stripe', stripeEvent({ metadata: { invoice_id: 'inv2' } }), LOC)
    expect(paid.status).toBe(200)
    expect(sent.map((e) => [e.triggerType, e.contactId, e.eventKey])).toEqual([
      ['payment_received', `c-${LOC}`, 'payment_received:invoice:inv1'],
      ['payment_received', `c-${LOC}`, 'payment_received:invoice:inv2'],
    ])
  })
})

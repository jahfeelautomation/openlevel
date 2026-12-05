import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import { afterEach, describe, expect, test } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import type { PaymentProvider } from '../lib/payments/provider'
import { createSquareAdapter } from '../lib/payments/square-adapter'
import { createStripeAdapter } from '../lib/payments/stripe-adapter'
import { invoicesRoute } from './invoices'
import { paymentsWebhookRoute } from './webhooks-payments'

// The real routes, real adapters and real SQL (PGlite). Only the processors'
// network calls are stand-ins, and every key here is made up. PGlite runs one
// query at a time, so the same-time tests prove the SQL conditions, not how two
// Postgres connections behave.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SIGNING = 'made-up-signing-value'
const ITEMS = [{ description: 'Inspection', quantity: 1, unit_amount: 25000 }]

type Row = Record<string, unknown>
type ProviderName = 'stripe' | 'square'

const open: PGlite[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((pg) => pg.close()))
})

async function setup(providerName: ProviderName = 'stripe') {
  const pg = new PGlite()
  open.push(pg)
  await pg.exec(SCHEMA)
  const real = new PgliteDatabase(pg)
  // Runs once, just before the first query that matches. It stands in for
  // something else changing the data between a read and a save.
  let before: { match: RegExp; run: () => Promise<unknown> } | null = null
  const db: Database = {
    async query<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (before?.match.test(sql)) {
        const { run } = before
        before = null
        await run()
      }
      return real.query<T>(sql, params)
    },
  }
  for (const id of ['locA', 'locB']) {
    await real.query('INSERT INTO locations (id, name, slug) VALUES ($1,$1,$1)', [id])
    await real.query("INSERT INTO contacts (id, location_id, name) VALUES ($1,$2,'Sample Person')", [`c-${id}`, id])
  }

  let links = 0
  let duringLink: (() => Promise<unknown>) | null = null
  const fetchImpl = (async () => {
    const n = ++links
    const run = duringLink
    duringLink = null
    if (run) await run()
    return new Response(
      JSON.stringify(
        providerName === 'stripe'
          ? { id: `cs_${n}`, url: `https://pay.test/${n}` }
          : { payment_link: { order_id: `order_${n}`, url: `https://pay.test/${n}` } },
      ),
      { status: 200 },
    )
  }) as typeof fetch
  const provider: PaymentProvider =
    providerName === 'stripe'
      ? createStripeAdapter({ secretKey: 'made-up', webhookSecret: SIGNING, fetchImpl })
      : createSquareAdapter({
          accessToken: 'made-up',
          webhookSignatureKey: SIGNING,
          squareLocationId: 'sq-location',
          fetchImpl,
        })
  const resolvePayments = async () => ({ ok: true as const, provider })

  const app = new Hono<AppEnv>()
  app.onError((_err, c) => c.json({ error: 'server error' }, 500))
  app.route('/pay', paymentsWebhookRoute({ db, resolvePayments }))
  app.use('/loc/:loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', c.req.param('loc'))
    await next()
  })
  app.route('/loc/:loc/invoices', invoicesRoute({ db, resolvePayments }))

  const call = (method: string, path: string, body?: unknown, loc = 'locA') =>
    app.request(`/loc/${loc}/invoices${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  async function addInvoice(over: Row = {}, loc = 'locA') {
    const row: Row = {
      id: 'inv1',
      number: `INV-${String(over.id ?? 'inv1')}`,
      status: 'sent',
      currency: 'usd',
      contact_id: `c-${loc}`,
      ...over,
    }
    await real.query(
      `INSERT INTO invoices (id, location_id, contact_id, number, status, currency, items, paid_at, payment_method)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        row.id,
        loc,
        row.contact_id,
        row.number,
        row.status,
        row.currency,
        JSON.stringify(ITEMS),
        row.paid_at ?? null,
        row.payment_method ?? null,
      ],
    )
  }

  const invoice = async (id = 'inv1') => (await real.query<Row>('SELECT * FROM invoices WHERE id=$1', [id]))[0]!
  const reviews = () => real.query<Row>('SELECT * FROM invoice_payment_reviews ORDER BY created_at, id')
  const payments = () =>
    real.query<Row>("SELECT * FROM timeline_events WHERE type='payment_received' ORDER BY occurred_at, id")

  return {
    real,
    call,
    addInvoice,
    invoice,
    reviews,
    payments,
    deliver: (body: unknown, loc = 'locA') => deliver(app, providerName, body, loc),
    before: (match: RegExp, run: () => Promise<unknown>) => {
      before = { match, run }
    },
    duringLink: (run: () => Promise<unknown>) => {
      duringLink = run
    },
    linkCount: () => links,
  }
}

/** Sign the body the way each processor does, then deliver it. */
function deliver(app: Hono<AppEnv>, provider: ProviderName, body: unknown, loc: string) {
  const raw = JSON.stringify(body)
  const url = `http://localhost/pay/webhook/${provider}/${loc}`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (provider === 'stripe') {
    const t = Math.floor(Date.now() / 1000)
    headers['stripe-signature'] = `t=${t},v1=${createHmac('sha256', SIGNING).update(`${t}.${raw}`).digest('hex')}`
  } else {
    headers['x-square-hmacsha256-signature'] = createHmac('sha256', SIGNING).update(url + raw).digest('base64')
  }
  return app.request(url, { method: 'POST', headers, body: raw })
}

function stripeEvent(session: Row = {}, type = 'checkout.session.completed') {
  return {
    type,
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

function squareEvent(payment: Row = {}) {
  return {
    type: 'payment.updated',
    data: {
      object: {
        payment: {
          id: 'sqpay_1',
          status: 'COMPLETED',
          order_id: 'order_1',
          amount_money: { amount: 25000, currency: 'USD' },
          ...payment,
        },
      },
    },
  }
}

describe('a matching payment', () => {
  test('a matching Stripe payment marks the invoice paid and logs it once', async () => {
    const t = await setup()
    await t.addInvoice()
    const res = await t.deliver(stripeEvent())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(await t.invoice()).toMatchObject({
      status: 'paid',
      payment_method: 'stripe',
      provider_payment_id: 'cs_paid',
    })
    const logged = await t.payments()
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({
      location_id: 'locA',
      contact_id: 'c-locA',
      ref_table: 'invoices',
      ref_id: 'inv1',
      payload: { number: 'INV-inv1', total_cents: 25000, method: 'stripe' },
    })
    expect(await t.reviews()).toEqual([])
  })

  test('a Square payment with a tip still matches, because the tip is not part of the invoice', async () => {
    const t = await setup('square')
    await t.addInvoice()
    expect((await t.call('POST', '/inv1/checkout-link')).status).toBe(200)
    const res = await t.deliver(
      squareEvent({
        tip_money: { amount: 5000, currency: 'USD' },
        total_money: { amount: 30000, currency: 'USD' },
      }),
    )

    expect(await res.json()).toEqual({ ok: true })
    expect(await t.invoice()).toMatchObject({ status: 'paid', provider_payment_id: 'sqpay_1' })
    expect(await t.payments()).toHaveLength(1)
  })

  test('an invoice with no contact is paid without a timeline entry', async () => {
    const t = await setup()
    await t.addInvoice({ contact_id: null })
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true })
    expect((await t.invoice()).status).toBe('paid')
    expect(await t.payments()).toEqual([])
  })

  test('the same payment sent again changes nothing', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.deliver(stripeEvent())
    const first = await t.invoice()
    const again = await t.deliver(stripeEvent())

    expect(await again.json()).toEqual({ ok: true, deduped: true })
    expect(await t.invoice()).toEqual(first)
    expect(await t.payments()).toHaveLength(1)
    expect(await t.reviews()).toEqual([])
  })

  test('two copies of one payment at the same time save one payment and one timeline entry', async () => {
    const t = await setup()
    await t.addInvoice()
    const results = await Promise.all([t.deliver(stripeEvent()), t.deliver(stripeEvent())])

    const bodies = (await Promise.all(results.map((r) => r.json()))) as Row[]
    expect(bodies.filter((b) => b.deduped)).toHaveLength(1)
    expect(await t.payments()).toHaveLength(1)
    expect(await t.reviews()).toEqual([])
  })

  test('two different payments at the same time pay the invoice once, and the other goes to a person', async () => {
    const t = await setup()
    await t.addInvoice()
    await Promise.all([t.deliver(stripeEvent({ id: 'cs_a' })), t.deliver(stripeEvent({ id: 'cs_b' }))])

    const paidBy = (await t.invoice()).provider_payment_id
    expect(['cs_a', 'cs_b']).toContain(paidBy)
    expect(await t.payments()).toHaveLength(1)
    const waiting = await t.reviews()
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({ reason: 'already_paid', payment_id: paidBy === 'cs_a' ? 'cs_b' : 'cs_a' })
  })

  test('the payment and its timeline entry are saved together, so a retry can finish the job', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.real.query("ALTER TABLE timeline_events ADD CONSTRAINT no_payments CHECK (type <> 'payment_received')")
    expect((await t.deliver(stripeEvent())).status).toBe(500)
    expect(await t.invoice()).toMatchObject({ status: 'sent', paid_at: null })

    await t.real.query('ALTER TABLE timeline_events DROP CONSTRAINT no_payments')
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true })
    expect(await t.payments()).toHaveLength(1)
  })
})

describe('a Stripe checkout that is not paid yet', () => {
  test('an unpaid checkout does not pay the invoice until Stripe says the money arrived', async () => {
    const t = await setup()
    await t.addInvoice()
    const pending = await t.deliver(stripeEvent({ payment_status: 'unpaid' }))
    expect(await pending.json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')

    const arrived = await t.deliver(stripeEvent({}, 'checkout.session.async_payment_succeeded'))
    expect(await arrived.json()).toEqual({ ok: true })
    expect((await t.invoice()).status).toBe('paid')
    expect(await t.payments()).toHaveLength(1)
  })

  test('a failed delayed payment leaves the invoice unpaid', async () => {
    const t = await setup()
    await t.addInvoice()
    const res = await t.deliver(
      stripeEvent({ payment_status: 'unpaid' }, 'checkout.session.async_payment_failed'),
    )
    expect(await res.json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')
    expect(await t.reviews()).toEqual([])
  })
})

describe('a payment that does not match', () => {
  test.each<[string, string, Row, Row]>([
    ['too little', 'amount', {}, { amount_total: 24999 }],
    ['too much', 'amount', {}, { amount_total: 25001 }],
    ['no amount', 'amount', {}, { amount_total: undefined }],
    ['another currency', 'currency', {}, { currency: 'cad' }],
    ['no currency', 'currency', {}, { currency: undefined }],
    ['a void invoice', 'void', { status: 'void' }, {}],
    [
      'an invoice a person already marked paid',
      'already_paid',
      { status: 'paid', paid_at: '2026-01-02T00:00:00Z', payment_method: 'check' },
      {},
    ],
    [
      'an old paid invoice that was sent again',
      'already_paid',
      { status: 'sent', paid_at: '2026-01-02T00:00:00Z', payment_method: 'stripe' },
      {},
    ],
  ])('a payment that cannot be applied goes to a person, once, and the invoice stays the same (%s)', async (_label, reason, over, session) => {
    const t = await setup()
    await t.addInvoice(over)
    const start = await t.invoice()
    const res = await t.deliver(stripeEvent(session))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, review: reason })
    expect(await (await t.deliver(stripeEvent(session))).json()).toEqual({ ok: true, deduped: true })

    expect(await t.invoice()).toEqual(start)
    expect(await t.payments()).toEqual([])
    const waiting = await t.reviews()
    expect(waiting).toHaveLength(1)
    const sent = { amount_total: 25000, currency: 'usd', ...session } as Row
    expect(waiting[0]).toMatchObject({
      location_id: 'locA',
      invoice_id: 'inv1',
      provider: 'stripe',
      payment_id: 'cs_paid',
      amount_cents: sent.amount_total ?? null,
      currency: sent.currency ?? null,
      reason,
      checked_at: null,
    })
  })

  test('a payment sent to a person is never applied by code later, even after it is checked', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.deliver(stripeEvent({ amount_total: 20000 }))
    const items = [{ description: 'Inspection', quantity: 1, unit_amount: 20000 }]
    expect((await t.call('PATCH', '/inv1', { items })).status).toBe(200)

    expect(await (await t.deliver(stripeEvent({ amount_total: 20000 }))).json()).toEqual({ ok: true, deduped: true })
    const id = String((await t.reviews())[0]?.id)
    expect((await t.call('POST', `/inv1/payment-reviews/${id}/checked`)).status).toBe(200)
    expect(await (await t.deliver(stripeEvent({ amount_total: 20000 }))).json()).toEqual({ ok: true, deduped: true })

    expect((await t.invoice()).status).toBe('sent')
    expect(await t.payments()).toEqual([])
  })

  test('a payment sent to a person just before the save is still not applied', async () => {
    const t = await setup()
    await t.addInvoice()
    t.before(/UPDATE invoices/, () =>
      t.real.query(
        `INSERT INTO invoice_payment_reviews (id, location_id, invoice_id, provider, payment_id, reason)
         VALUES ('r1','locA','inv1','stripe','cs_paid','amount')`,
      ),
    )
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true, deduped: true })
    expect((await t.invoice()).status).toBe('sent')
  })

  test('if the record for a person cannot be saved, the processor is asked to send the payment again', async () => {
    const t = await setup()
    await t.addInvoice({ status: 'void' })
    await t.real.query("ALTER TABLE invoice_payment_reviews ADD CONSTRAINT no_void CHECK (reason <> 'void')")
    expect((await t.deliver(stripeEvent())).status).toBe(500)
    expect(await t.reviews()).toEqual([])

    await t.real.query('ALTER TABLE invoice_payment_reviews DROP CONSTRAINT no_void')
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true, review: 'void' })
    expect(await t.reviews()).toHaveLength(1)
  })

  test.each<[string, string, string]>([
    ['voided', "UPDATE invoices SET status='void' WHERE id='inv1'", 'void'],
    ['given a new total', `UPDATE invoices SET items='[{"description":"X","quantity":1,"unit_amount":1}]'`, 'amount'],
    ['given a new currency', "UPDATE invoices SET currency='cad' WHERE id='inv1'", 'currency'],
    ['paid by hand', "UPDATE invoices SET status='paid', paid_at=now() WHERE id='inv1'", 'already_paid'],
  ])('an invoice changed just before the save is checked again (%s)', async (_label, change, reason) => {
    const t = await setup()
    await t.addInvoice()
    t.before(/UPDATE invoices/, () => t.real.query(change))
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true, review: reason })
    expect((await t.invoice()).payment_method).toBeNull()
    expect(await t.payments()).toEqual([])
  })

  test('if the invoice keeps changing, the processor is asked to send the payment again', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.addInvoice({ id: 'inv-b' }, 'locB')
    // The same payment ID, but in another location and from another processor.
    await t.real.query(
      `INSERT INTO invoice_payment_reviews (id, location_id, invoice_id, provider, payment_id, reason)
       VALUES ('r-b','locB','inv-b','stripe','cs_paid','amount'), ('r-sq','locA','inv1','square','cs_paid','amount')`,
    )
    const rename = (to: string) =>
      t.real.query(`UPDATE invoices SET items=jsonb_set(items, '{0,description}', to_jsonb($1::text)) WHERE id='inv1'`, [to])
    t.before(/UPDATE invoices/, async () => {
      await rename('First edit')
      t.before(/UPDATE invoices/, () => rename('Second edit'))
    })

    const res = await t.deliver(stripeEvent())
    expect(res.status).toBe(500)
    expect(await t.invoice()).toMatchObject({ status: 'sent', provider_payment_id: null })
    expect(await t.payments()).toEqual([])
    expect(await t.reviews()).toHaveLength(2)
  })

  test.each<[string, string]>([
    ['in another location', "('r-b','locB','inv-b','stripe','cs_paid','amount')"],
    ['from another processor', "('r-sq','locA','inv1','square','cs_paid','amount')"],
  ])('a payment to check with the same ID %s does not stop this payment', async (_label, row) => {
    const t = await setup()
    await t.addInvoice()
    await t.addInvoice({ id: 'inv-b' }, 'locB')
    await t.real.query(
      `INSERT INTO invoice_payment_reviews (id, location_id, invoice_id, provider, payment_id, reason) VALUES ${row}`,
    )
    expect(await (await t.deliver(stripeEvent())).json()).toEqual({ ok: true })
    expect((await t.invoice()).status).toBe('paid')
    expect(await t.payments()).toHaveLength(1)
  })

  test('an amount that is not whole cents goes to a person with no amount saved', async () => {
    const t = await setup()
    await t.addInvoice()
    expect(await (await t.deliver(stripeEvent({ amount_total: 12.5 }))).json()).toEqual({ ok: true, review: 'amount' })
    expect(await t.reviews()).toMatchObject([{ amount_cents: null }])
    expect((await t.invoice()).status).toBe('sent')
  })

  test('a link saved for one processor does not match a payment from another', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.real.query(
      `INSERT INTO invoice_checkout_links (location_id, provider, external_id, invoice_id) VALUES ('locA','square','cs_paid','inv1')`,
    )
    expect(await (await t.deliver(stripeEvent({ metadata: {} }))).json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')
    expect(await t.reviews()).toEqual([])
  })
})

describe('whose payment it is', () => {
  test.each<[ProviderName, unknown]>([
    ['stripe', stripeEvent({ metadata: {} })],
    ['square', squareEvent({ order_id: 'someone-elses-sale' })],
  ])('a payment unrelated to any invoice is ignored and saves nothing (%s)', async (name, event) => {
    const t = await setup(name)
    await t.addInvoice()
    expect(await (await t.deliver(event)).json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')
    expect(await t.reviews()).toEqual([])
  })

  test.each<[ProviderName, unknown]>([
    ['stripe', stripeEvent()],
    ['square', squareEvent()],
  ])('a payment sent to another location cannot touch this invoice (%s)', async (name, event) => {
    const t = await setup(name)
    await t.addInvoice()
    await t.call('POST', '/inv1/checkout-link')
    expect(await (await t.deliver(event, 'locB')).json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')
    expect(await t.reviews()).toEqual([])
  })
})

describe('checkout links', () => {
  test('a payment through an older Square link still finds its invoice', async () => {
    const t = await setup('square')
    await t.addInvoice()
    await t.call('POST', '/inv1/checkout-link')
    await t.call('POST', '/inv1/checkout-link')
    expect((await t.invoice()).checkout_external_id).toBe('order_2')

    expect(await (await t.deliver(squareEvent({ order_id: 'order_1' }))).json()).toEqual({ ok: true })
    expect((await t.invoice()).status).toBe('paid')
  })

  test('changing the items clears the link, and paying the old amount goes to a person', async () => {
    const t = await setup('square')
    await t.addInvoice()
    await t.call('POST', '/inv1/checkout-link')
    const items = [{ description: 'Inspection', quantity: 2, unit_amount: 25000 }]
    expect((await t.call('PATCH', '/inv1', { items })).status).toBe(200)
    expect(await t.invoice()).toMatchObject({
      checkout_url: null,
      checkout_external_id: null,
      checkout_provider: null,
    })

    expect(await (await t.deliver(squareEvent())).json()).toEqual({ ok: true, review: 'amount' })
    expect((await t.invoice()).status).toBe('sent')
  })

  test('changing the currency clears the link, but saving the same items and currency keeps it', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.call('POST', '/inv1/checkout-link')
    expect((await t.call('PATCH', '/inv1', { items: ITEMS, currency: 'usd', notes: 'Thanks' })).status).toBe(200)
    expect(await t.invoice()).toMatchObject({ checkout_url: 'https://pay.test/1', notes: 'Thanks' })

    expect((await t.call('PATCH', '/inv1', { currency: 'cad' })).status).toBe(200)
    expect((await t.invoice()).checkout_url).toBeNull()
  })

  test.each<[string, string]>([
    ['edited', `UPDATE invoices SET items='[{"description":"X","quantity":1,"unit_amount":1}]'`],
    ['given a new currency', "UPDATE invoices SET currency='cad' WHERE id='inv1'"],
    ['paid', "UPDATE invoices SET status='paid', paid_at=now() WHERE id='inv1'"],
    ['voided', "UPDATE invoices SET status='void' WHERE id='inv1'"],
  ])('a link is not handed out if the invoice changed while it was being made, but it can still be matched (%s)', async (_label, change) => {
    const t = await setup('square')
    await t.addInvoice()
    t.duringLink(() => t.real.query(change))
    const res = await t.call('POST', '/inv1/checkout-link')
    expect(res.status).toBe(409)
    expect((await res.json()) as Row).not.toHaveProperty('checkoutUrl')
    expect((await t.invoice()).checkout_url).toBeNull()

    const paid = (await (await t.deliver(squareEvent())).json()) as Row
    expect(paid.review).toBeTruthy()
  })

  test('two links made at the same time give both people the same link, and both can be matched', async () => {
    const t = await setup('square')
    await t.addInvoice()
    const results = await Promise.all([
      t.call('POST', '/inv1/checkout-link'),
      t.call('POST', '/inv1/checkout-link'),
    ])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    const bodies = (await Promise.all(results.map((r) => r.json()))) as { checkoutUrl: string }[]
    const current = (await t.invoice()).checkout_url
    expect(bodies.map((b) => b.checkoutUrl)).toEqual([current, current])
    expect(t.linkCount()).toBe(2)

    expect(await (await t.deliver(squareEvent({ id: 'p1', order_id: 'order_1' }))).json()).toEqual({ ok: true })
    expect(await (await t.deliver(squareEvent({ id: 'p2', order_id: 'order_2' }))).json()).toEqual({
      ok: true,
      review: 'already_paid',
    })
  })

  test.each<[string, string]>([
    ['paid', "UPDATE invoices SET status='paid', paid_at=now() WHERE id='inv1'"],
    ['given a new total', `UPDATE invoices SET items='[{"description":"X","quantity":1,"unit_amount":1}]'`],
    ['given a new currency', "UPDATE invoices SET currency='cad' WHERE id='inv1'"],
  ])('a link someone else just made is not handed out if the invoice was then %s', async (_label, change) => {
    const t = await setup()
    await t.addInvoice()
    t.duringLink(async () => {
      expect((await t.call('POST', '/inv1/checkout-link')).status).toBe(200)
      await t.real.query(change)
    })
    const res = await t.call('POST', '/inv1/checkout-link')
    expect(res.status).toBe(409)
    expect((await res.json()) as Row).not.toHaveProperty('checkoutUrl')
    expect(t.linkCount()).toBe(2)
  })

  test('the old link is not handed out if the items changed while a new one was made', async () => {
    const t = await setup()
    await t.addInvoice()
    expect((await t.call('POST', '/inv1/checkout-link')).status).toBe(200)
    // Same total, so only the link's own check can refuse it.
    t.duringLink(() =>
      t.real.query(`UPDATE invoices SET items=jsonb_set(items, '{0,description}', '"Renamed"') WHERE id='inv1'`),
    )
    const res = await t.call('POST', '/inv1/checkout-link')
    expect(res.status).toBe(409)
    expect((await res.json()) as Row).not.toHaveProperty('checkoutUrl')
  })

  test('a link saved in another location does not match a payment here', async () => {
    const t = await setup('square')
    await t.addInvoice()
    await t.real.query(
      `INSERT INTO invoice_checkout_links (location_id, provider, external_id, invoice_id) VALUES ('locB','square','order_b','inv1')`,
    )
    expect(await (await t.deliver(squareEvent({ order_id: 'order_b' }))).json()).toEqual({ ok: true, ignored: true })
    expect((await t.invoice()).status).toBe('sent')
  })

  test('updating the database keeps links made before this change, and is safe to repeat', async () => {
    const t = await setup('square')
    await t.addInvoice()
    await t.real.query(
      `UPDATE invoices SET checkout_provider='square', checkout_external_id='order_old', checkout_url='https://pay.test/old'`,
    )
    await open[0]!.exec(SCHEMA)
    await open[0]!.exec(SCHEMA)
    expect(await t.real.query('SELECT location_id, invoice_id, provider, external_id FROM invoice_checkout_links')).toEqual([
      { location_id: 'locA', invoice_id: 'inv1', provider: 'square', external_id: 'order_old' },
    ])
    expect(await (await t.deliver(squareEvent({ order_id: 'order_old' }))).json()).toEqual({ ok: true })
  })
})

describe('what a person can do', () => {
  const PAID = { status: 'paid', paid_at: '2026-01-02T00:00:00Z', payment_method: 'check' }
  const ACTIONS: [string, string, string, unknown?][] = [
    ['edit', 'PATCH', '/inv1', { items: [{ description: 'New', quantity: 1, unit_amount: 1 }] }],
    ['send', 'POST', '/inv1/send'],
    ['record a payment', 'POST', '/inv1/record-payment', { method: 'cash' }],
    ['make a payment link', 'POST', '/inv1/checkout-link'],
    ['void', 'POST', '/inv1/void'],
  ]
  const PAID_ERROR = 'This invoice is already paid. Nothing was changed.'
  const STATES: [string, Row, string][] = [
    ['paid', PAID, PAID_ERROR],
    ['void', { status: 'void' }, 'This invoice is void. Nothing was changed.'],
    ['old paid, then sent again', { ...PAID, status: 'sent' }, PAID_ERROR],
  ]

  test.each(
    STATES.flatMap(([state, over, error]) => ACTIONS.map((a) => [`${a[0]}, ${state}`, over, error, a] as const)),
  )('a paid or void invoice cannot be changed (%s)', async (_label, over, error, [, method, path, body]) => {
    const t = await setup()
    await t.addInvoice(over)
    const start = await t.invoice()
    const res = await t.call(method, path, body)

    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe(error)
    expect(await t.invoice()).toEqual(start)
    expect(await t.real.query('SELECT * FROM timeline_events')).toEqual([])
    expect(t.linkCount()).toBe(0)
  })

  test.each(ACTIONS)('an invoice in another location is not found (%s)', async (_label, method, path, body) => {
    const t = await setup()
    await t.addInvoice()
    const start = await t.invoice()
    expect((await t.call(method, path, body, 'locB')).status).toBe(404)
    expect(await t.invoice()).toEqual(start)
  })

  test.each([
    ['edit', 'PATCH', '/inv1', { notes: 'x' }],
    ['send', 'POST', '/inv1/send', undefined],
    ['void', 'POST', '/inv1/void', undefined],
    ['record a payment', 'POST', '/inv1/record-payment', { method: 'cash' }],
  ] as const)('a payment that arrives just before a person saves is kept (%s)', async (_label, method, path, body) => {
    const t = await setup()
    await t.addInvoice()
    t.before(/UPDATE invoices/, async () => t.deliver(stripeEvent()))
    expect((await t.call(method, path, body)).status).toBe(409)
    expect(await t.invoice()).toMatchObject({ status: 'paid', payment_method: 'stripe', notes: null })
    expect(await t.payments()).toHaveLength(1)
  })

  test('recording a payment twice at the same time saves one payment and one timeline entry', async () => {
    const t = await setup()
    await t.addInvoice()
    const results = await Promise.all([
      t.call('POST', '/inv1/record-payment', { method: 'cash' }),
      t.call('POST', '/inv1/record-payment', { method: 'check' }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await t.payments()).toHaveLength(1)
    expect((await t.payments())[0]?.payload).toMatchObject({ method: (await t.invoice()).payment_method })
  })

  test('an edit with nothing in it is refused clearly', async () => {
    const t = await setup()
    await t.addInvoice()
    const start = await t.invoice()
    expect((await t.call('PATCH', '/inv1', {})).status).toBe(400)
    expect(await t.invoice()).toEqual(start)
  })

  test('the invoice list shows payments to check, and checking one changes only that record', async () => {
    const t = await setup()
    await t.addInvoice()
    await t.addInvoice({ id: 'inv2' })
    await t.deliver(stripeEvent({ amount_total: 100 }))
    const start = await t.invoice()
    const list = async (loc = 'locA') =>
      ((await (await t.call('GET', '', undefined, loc)).json()) as { paymentReviews: Row[] }).paymentReviews
    const shown = await list()
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ invoice_id: 'inv1', amount_cents: 100, reason: 'amount' })
    expect(await list('locB')).toEqual([])

    const id = String(shown[0]?.id)
    expect((await t.call('POST', `/inv1/payment-reviews/${id}/checked`, undefined, 'locB')).status).toBe(404)
    expect((await t.call('POST', `/inv2/payment-reviews/${id}/checked`)).status).toBe(404)
    expect(await list()).toHaveLength(1)

    expect((await t.call('POST', `/inv1/payment-reviews/${id}/checked`)).status).toBe(200)
    const checkedAt = (await t.reviews())[0]?.checked_at
    expect(checkedAt).toBeTruthy()
    expect((await t.call('POST', `/inv1/payment-reviews/${id}/checked`)).status).toBe(200)
    expect((await t.reviews())[0]?.checked_at).toEqual(checkedAt)
    expect(await list()).toEqual([])
    expect(await t.invoice()).toEqual(start)
    expect(await t.payments()).toEqual([])
  })
})

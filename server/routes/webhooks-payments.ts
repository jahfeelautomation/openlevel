import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { paymentReceivedEvent } from '../lib/event-key'
import { invoiceTotalCents } from '../lib/invoice-math'
import type { PaymentEvent } from '../lib/payments/provider'
import { resolvePaymentProvider } from '../lib/payments/resolve'
import { InvoicesRepo, isOpenInvoice } from '../repos/invoices-repo'
import type { Invoice, PaymentReviewReason } from '../repos/invoices-repo'

type CompletedPayment = Extract<PaymentEvent, { type: 'payment_completed' }>

/** Why this payment can't be applied to this invoice, or null if it can. A
 *  missing amount or currency doesn't match. */
function paymentProblem(invoice: Invoice, payment: CompletedPayment): PaymentReviewReason | null {
  if (invoice.status === 'void') return 'void'
  if (!isOpenInvoice(invoice)) return 'already_paid'
  if (payment.currency?.toLowerCase() !== invoice.currency.toLowerCase()) return 'currency'
  if (payment.amountCents !== invoiceTotalCents(invoice.items)) return 'amount'
  return null
}

/**
 * The URL the processor actually signed over. Square signs the PUBLIC https URL
 * configured in its dashboard, but behind Traefik the node server sees http://,
 * so we restore the scheme from X-Forwarded-Proto before verification.
 */
function deliveredUrl(c: Context<AppEnv>): string {
  const url = new URL(c.req.url)
  const proto = c.req.header('x-forwarded-proto')
  if (proto) url.protocol = `${proto}:`
  return url.toString()
}

/**
 * Public payment-processor webhooks (Module 48). Mounted under /api/public/pay
 * with NO session auth — the processor's signature is the only credential, and
 * verification runs over the RAW body before anything is parsed. The URL names
 * the location, so the right per-location secret is resolved and every DB
 * access below is scoped to that location:
 *
 *   POST /webhook/:provider/:locationId   processor event delivery
 *   GET  /success                         where the customer lands after paying
 *
 * A verified payment marks its invoice paid only if the invoice is open and the
 * amount and currency match exactly. It uses the same save as a manual payment
 * (savePayment). Any other payment for an invoice here is saved for a person to
 * check, and code never applies it later. Processors retry, so the same payment
 * again answers 200 deduped. We answer 200 only once the result is saved. The
 * rules are in workflows/invoice-payments/CONTEXT.md.
 */
export function paymentsWebhookRoute(deps: {
  db: Database
  /** Starts the "Payment received" automations when a payment is applied. */
  dispatch?: WorkflowDispatch
  /** Injectable for tests — defaults to the real settings+vault resolver. */
  resolvePayments?: typeof resolvePaymentProvider
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const resolvePayments = deps.resolvePayments ?? resolvePaymentProvider

  app.post('/webhook/:provider/:locationId', async (c) => {
    const providerName = c.req.param('provider')
    const locationId = c.req.param('locationId')
    const rawBody = await c.req.text()

    // The location must exist AND have this provider connected — anything else
    // is indistinguishable from a probe, so it gets a plain 404.
    const resolved = await resolvePayments(deps.db, locationId)
    if (!resolved.ok || resolved.provider.name !== providerName) return c.json({ error: 'not found' }, 404)

    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(c.req.header())) headers[k.toLowerCase()] = v
    if (!resolved.provider.verifyWebhook({ rawBody, headers, url: deliveredUrl(c) })) {
      return c.json({ error: 'invalid signature' }, 401)
    }

    const event = resolved.provider.parseEvent(rawBody)
    if (event.type !== 'payment_completed') return c.json({ ok: true, ignored: true })

    const repo = new InvoicesRepo(deps.db, locationId)
    // Check, then save. If the invoice changed in between, nothing is saved, so
    // check it again. If that happens twice, ask the processor to retry.
    for (let attempt = 0; attempt < 2; attempt++) {
      // Stripe round-trips our invoice id in signed metadata; Square only echoes
      // its order id, so that one is matched through the links we saved.
      const invoice = event.invoiceId
        ? await repo.get(event.invoiceId)
        : await repo.findByCheckoutLink(providerName, event.externalId)
      // It doesn't match an invoice here. Answer 200, so the processor stops
      // sending a payment we can't apply.
      if (!invoice) return c.json({ ok: true, ignored: true })
      // Already applied. Start the automations again: if the first delivery failed to
      // start them, this retry does, and the event key stops a second run.
      if (invoice.provider_payment_id === event.paymentId) {
        await deps.dispatch?.(paymentReceivedEvent(locationId, invoice))
        return c.json({ ok: true, deduped: true })
      }

      const reason = paymentProblem(invoice, event)
      if (reason) {
        const added = await repo.addPaymentReview({
          invoiceId: invoice.id,
          provider: providerName,
          paymentId: event.paymentId,
          amountCents: event.amountCents,
          currency: event.currency,
          reason,
        })
        return c.json(added ? { ok: true, review: reason } : { ok: true, deduped: true })
      }

      const paid = await repo.savePayment(invoice, providerName, event.paymentId)
      if (paid) {
        await deps.dispatch?.(paymentReceivedEvent(locationId, paid))
        return c.json({ ok: true })
      }
      if (await repo.hasPaymentReview(providerName, event.paymentId))
        return c.json({ ok: true, deduped: true })
    }
    return c.json({ error: 'the invoice kept changing, please retry' }, 500)
  })

  // Where the processor's hosted page sends the customer afterwards. Honest
  // copy: the paid-mark arrives via webhook, which may land moments later.
  app.get('/success', (c) =>
    c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Payment complete</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a}main{text-align:center;padding:2rem}h1{font-size:1.5rem}p{color:#475569}</style></head><body><main><h1>Thanks — your payment went through.</h1><p>Your receipt comes from the payment provider. You can close this tab.</p></main></body></html>`,
    ),
  )

  return app
}

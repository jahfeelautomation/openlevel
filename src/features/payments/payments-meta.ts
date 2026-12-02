import type { BadgeProps } from '../../components/ui/badge'
import { ApiError, type InvoiceItem, type InvoiceStatus, type PaymentReview } from '../../lib/api'
import { formatMoneyExact } from '../../lib/utils'

/**
 * Sum of every line (quantity × unit_amount), in cents. This deliberately
 * mirrors the server's `invoiceTotalCents` (server/lib/invoice-math.ts): an
 * invoice's total is ALWAYS derived from its items, never stored, so the figure
 * shown on screen is computed the same way the server computes it and can never
 * drift from the lines that justify it.
 */
export function invoiceTotalCents(items: InvoiceItem[]): number {
  return items.reduce((sum, it) => sum + it.quantity * it.unit_amount, 0)
}

/** How each status reads + colors in the UI. */
export const STATUS_META: Record<InvoiceStatus, { label: string; badge: BadgeProps['variant'] }> = {
  draft: { label: 'Draft', badge: 'slate' },
  sent: { label: 'Sent', badge: 'amber' },
  paid: { label: 'Paid', badge: 'green' },
  void: { label: 'Void', badge: 'outline' },
}

export function statusMeta(status: string): { label: string; badge: BadgeProps['variant'] } {
  return STATUS_META[status as InvoiceStatus] ?? { label: status, badge: 'slate' }
}

/** Payment methods offered when recording a payment (bookkeeping only — none of
 *  these move money; they record how the customer already paid). */
export const PAYMENT_METHODS: { value: string; label: string }[] = [
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
  { value: 'check', label: 'Check' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'manual', label: 'Other' },
]

const PROVIDER_LABEL: Record<string, string> = { stripe: 'Stripe', square: 'Square' }

/** Why a provider payment wasn't applied to its invoice. */
const REVIEW_REASON: Record<PaymentReview['reason'], string> = {
  void: 'the invoice was void',
  already_paid: 'the invoice was already paid',
  currency: 'the currency was different or missing',
  amount: "the amount was missing or didn't match the invoice total",
}

/** What happened to a payment that needs checking. Only US dollar amounts are
 *  shown, because some other currencies don't use two decimal places. */
export function reviewText(r: PaymentReview): string {
  const provider = PROVIDER_LABEL[r.provider] ?? r.provider
  const why = `was not applied because ${REVIEW_REASON[r.reason]}.`
  if (r.currency?.toLowerCase() === 'usd' && r.amount_cents !== null)
    return `${provider} payment of ${formatMoneyExact(r.amount_cents)} ${why}`
  const currency = r.currency ? ` in ${r.currency.toUpperCase()}` : ''
  return `${provider} payment${currency} ${why} Check the amount in ${provider}.`
}

/** What to say when we can't tell if the server did what was asked. */
const UNCONFIRMED = {
  create: "We couldn't confirm that the invoice was created. Check the list before you try again.",
  save: "We couldn't confirm that your changes were saved. They're still here, so you can save again.",
  send: "We couldn't confirm that the invoice was marked sent. Check the invoice before you try again.",
  record: "We couldn't confirm that the payment was recorded. Check the invoice before you try again.",
  void: "We couldn't confirm that the invoice was voided. Check the invoice before you try again.",
  link: "We couldn't confirm that the payment link was saved. Check the invoice before you try again.",
  check: "We couldn't confirm that the payment was marked checked. If it's still here, try again.",
}

export type InvoiceAction = keyof typeof UNCONFIRMED

/** Why an action failed. Only an answer from our server can say that nothing
 *  changed. With no answer or a server error, we can't be sure. */
export function failureText(action: InvoiceAction, e: unknown): string {
  if (!(e instanceof ApiError)) return UNCONFIRMED[action]
  if (e.status === 404) return 'This could not be found. Nothing was changed.'
  if (e.status === 400)
    return action === 'save'
      ? 'Nothing was saved. Every item needs a description, a whole number for the quantity and a price of $0 or more.'
      : "The server couldn't accept this. Nothing was changed."
  // A 502 from the link route is the provider's own reason, such as a bad key.
  if ([401, 403, 409, 422].includes(e.status) || (action === 'link' && e.status === 502)) return e.message
  return UNCONFIRMED[action]
}

/** A due date's human urgency, computed from real dates only. The due date is a
 *  calendar day stored at UTC midnight (operator-picked in a date input), so we
 *  compare its UTC calendar day against the operator's LOCAL today and render it
 *  in UTC — otherwise an Arizona viewer sees "Jun 12" as "Jun 11" and a same-day
 *  invoice mislabels as due tomorrow. */
export function dueLabel(dueAt: string | null): { text: string; overdue: boolean } | null {
  if (!dueAt) return null
  const due = new Date(dueAt)
  if (Number.isNaN(due.getTime())) return null
  const now = new Date()
  const dueCal = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate())
  const todayCal = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const days = Math.round((dueCal - todayCal) / 86_400_000)
  const date = due.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  if (days < 0) return { text: `Due ${date}`, overdue: true }
  if (days === 0) return { text: 'Due today', overdue: false }
  if (days === 1) return { text: 'Due tomorrow', overdue: false }
  return { text: `Due ${date}`, overdue: false }
}

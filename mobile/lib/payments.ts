import { dollars } from './deals'
import { addUp, type Line, type LineDraft, linesToSave } from './selling'
import { at } from './when'

/** Payments: the website's rules (src/features/payments). Amounts are cents. OpenLevel never charges a card. */
export interface Invoice {
  id: string; contact_id: string | null; number: string; status: string; items: Line[]; notes: string | null
  due_at: string | null; paid_at: string | null; payment_method: string | null; checkout_url: string | null
}
export interface Review { id: string; invoice_id: string; provider: string; amount_cents: number | null; currency: string | null; reason: string }
export interface Coupon {
  id: string; code: string; description: string | null; discount_type: string; discount_value: number
  status: string; max_redemptions: number | null; times_redeemed: number; expires_at: string | null
}

export const exact = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })

const INVOICE: Record<string, string> = { draft: 'Draft', sent: 'Sent', paid: 'Paid', void: 'Void' }
export const invoiceStatus = (status: string) => INVOICE[status] ?? status

export const METHODS = [
  { id: 'card', label: 'Card' },
  { id: 'cash', label: 'Cash' },
  { id: 'check', label: 'Check' },
  { id: 'bank_transfer', label: 'Bank transfer' },
  { id: 'manual', label: 'Other' },
]

const PROVIDER: Record<string, string> = { stripe: 'Stripe', square: 'Square' }
const REASON: Record<string, string> = {
  void: 'the invoice was void',
  already_paid: 'the invoice was already paid',
  currency: 'the currency was different or missing',
  amount: "the amount was missing or didn't match the invoice total",
}

/** What happened to a payment that was not applied. Only US dollars are shown as an amount. */
export function reviewText(r: Pick<Review, 'provider' | 'reason' | 'amount_cents' | 'currency'>): string {
  const provider = PROVIDER[r.provider] ?? r.provider
  const why = `was not applied because ${REASON[r.reason]}.`
  if (r.currency?.toLowerCase() === 'usd' && r.amount_cents !== null) return `${provider} payment of ${exact(r.amount_cents)} ${why}`
  return `${provider} payment${r.currency ? ` in ${r.currency.toUpperCase()}` : ''} ${why} Check the amount in ${provider}.`
}

/** The typed lines, or null while one of them is not a line the server keeps. */
export function invoiceItems(drafts: LineDraft[]): Line[] | null {
  const list = linesToSave(drafts)
  return list?.every((line) => line.description && Number.isInteger(line.quantity) && line.quantity >= 1) ? list : null
}

export function invoiceBlock(changed: boolean, count: number): string | null {
  if (changed) return 'Save your changes first.'
  return count ? null : 'Add a line first.'
}

export function bandTotals(list: { status: string; items: Line[] }[]) {
  const of = (status: string) => list.filter((i) => i.status === status)
  const sum = (status: string) => of(status).reduce((n, i) => n + addUp(i.items), 0)
  return { owed: sum('sent'), sent: of('sent').length, paid: sum('paid'), paidCount: of('paid').length, drafts: of('draft').length }
}

/** The calendar day of a date kept at midnight UTC, or ''. */
export const utcDay = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : '')

/** When it is due, by the day that was picked and not by the clock. */
export function dueText(iso: string | null, now = new Date()): { text: string; late: boolean } | null {
  if (!iso) return null
  const due = at(utcDay(iso), '12:00')
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12)
  const days = Math.round((due.getTime() - today.getTime()) / 86_400_000)
  if (days === 0 || days === 1) return { text: days ? 'Due tomorrow' : 'Due today', late: false }
  const year = due.getFullYear() === now.getFullYear() ? undefined : ('numeric' as const)
  return { text: `Due ${due.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year })}`, late: days < 0 }
}

/** Why a change to money did not go through. Only our server's own refusal can say that nothing changed. */
export function failed(what: string, error: unknown): string {
  const { status, message } = (error ?? {}) as { status?: number; message?: string }
  if (status === 404) return 'This could not be found. Nothing was changed.'
  // A 502 on a payment link is the provider's own reason, such as a bad key.
  if (message && status && ([400, 401, 403, 409, 422].includes(status) || (status === 502 && what.includes('link')))) return message
  return `We couldn't confirm that ${what}. Check it before you try again.`
}

export const INTERVALS = [
  { id: 'day', label: 'Daily' },
  { id: 'week', label: 'Weekly' },
  { id: 'month', label: 'Monthly' },
  { id: 'year', label: 'Yearly' },
]
const SUFFIX: Record<string, string> = { day: '/day', week: '/wk', month: '/mo', year: '/yr' }
export const priceText = (cents: number, interval: string | null) => `${exact(cents)}${SUFFIX[interval ?? ''] ?? ''}`

const SUBSCRIPTION: Record<string, string> = { active: 'Active', paused: 'Paused', canceled: 'Canceled' }
export const subscriptionStatus = (status: string) => SUBSCRIPTION[status] ?? status

export function methodName(method: string): string {
  const known: Record<string, string> = { card: 'Card', cash: 'Cash', bank_transfer: 'Bank transfer', check: 'Check', manual: 'Manual', other: 'Other' }
  const words = method.replace(/_/g, ' ').trim()
  return known[method] ?? (words ? words[0]!.toUpperCase() + words.slice(1) : 'Other')
}

export const couponLabel = (c: Coupon) => (c.discount_type === 'percent' ? `${c.discount_value}% off` : `${exact(c.discount_value)} off`)
export const couponUsage = (c: Coupon) =>
  c.max_redemptions === null ? `${c.times_redeemed} redeemed` : `${c.times_redeemed} / ${c.max_redemptions} used`

/** What a coupon is right now. An active one can still be expired or used up. */
export function couponState(c: Coupon, now = new Date()): string {
  if (c.status !== 'active') return c.status === 'archived' ? 'Archived' : c.status
  if (c.expires_at !== null && Date.parse(c.expires_at) <= now.getTime()) return 'Expired'
  return c.max_redemptions !== null && c.times_redeemed >= c.max_redemptions ? 'Limit reached' : 'Active'
}

export const endOfDay = (day: string) => new Date(at(day, '23:59').getTime() + 59_000).toISOString()

export interface CouponDraft { code: string; type: string; value: string; limit: string; about: string; until: string }

/** The coupon to save, or what is wrong with it. */
export function couponToSave(d: CouponDraft) {
  if (!d.code.trim()) return 'Give it a code.'
  const percent = d.type === 'percent'
  const value = percent ? (/^\d{1,3}$/.test(d.value.trim()) ? Number(d.value) : 0) : dollars(d.value)
  if (percent && (!value || value > 100)) return 'A percent off has to be a whole number from 1 to 100.'
  if (!value) return 'Enter the amount off.'
  if (d.limit.trim() && !/^[1-9]\d{0,8}$/.test(d.limit.trim())) return 'The limit has to be a whole number, or empty for no limit.'
  return {
    code: d.code.trim(),
    discountType: d.type,
    discountValue: value,
    maxRedemptions: d.limit.trim() ? Number(d.limit) : null,
    description: d.about.trim() || null,
    expiresAt: d.until ? endOfDay(d.until) : null,
  }
}

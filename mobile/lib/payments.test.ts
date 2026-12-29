import { describe, expect, it } from 'vitest'
import * as coupons from '../../src/features/payments/coupons-meta'
import * as web from '../../src/features/payments/payments-meta'
import * as products from '../../src/features/payments/products-meta'
import * as subscriptions from '../../src/features/payments/subscriptions-meta'
import * as transactions from '../../src/features/payments/transactions-meta'
import {
  bandTotals, couponLabel, couponState, couponToSave, couponUsage, dueText, endOfDay, exact, failed, INTERVALS, invoiceBlock, invoiceItems,
  invoiceStatus, methodName, METHODS, priceText, reviewText, subscriptionStatus, utcDay,
} from './payments'

const line = (description: string, quantity: string, price: string) => ({ description, quantity, price })

describe('invoices on the phone', () => {
  it('uses the same words as the website', () => {
    for (const s of ['draft', 'sent', 'paid', 'void', 'odd']) expect(invoiceStatus(s)).toBe(web.statusMeta(s).label)
    expect(METHODS).toEqual(web.PAYMENT_METHODS.map((m) => ({ id: m.value, label: m.label })))
    const base = { id: 'r', invoice_id: 'i', provider: 'stripe', payment_id: 'p', amount_cents: 5000, currency: 'usd', created_at: '' }
    for (const reason of ['void', 'already_paid', 'currency', 'amount'] as const)
      for (const change of [{}, { currency: 'cad' }, { amount_cents: null }, { currency: null, provider: 'other' }]) {
        const review = { ...base, reason, ...change }
        expect(reviewText(review)).toBe(web.reviewText(review))
      }
  })
  it('only takes lines the server will keep, with nothing misread', () => {
    expect(invoiceItems([line(' Roof ', '2', '1,250.50')])).toEqual([{ description: 'Roof', quantity: 2, unit_amount: 125050 }])
    expect(invoiceItems([line('', '1', '5')])).toBeNull()
    expect(invoiceItems([line('Roof', '1.5', '5')])).toBeNull()
    expect(invoiceItems([line('Roof', '0', '5')])).toBeNull()
    expect(invoiceItems([line('Roof', '1', 'abc')])).toBeNull()
  })
  it('will not send or take money on an invoice that is not ready', () => {
    expect(invoiceBlock(true, 1)).toBe('Save your changes first.')
    expect(invoiceBlock(false, 0)).toBe('Add a line first.')
    expect(invoiceBlock(false, 1)).toBeNull()
  })
  it('adds up what is owed and what is paid', () => {
    const items = [{ description: 'a', quantity: 2, unit_amount: 500 }]
    expect(bandTotals([{ status: 'sent', items }, { status: 'paid', items }, { status: 'paid', items }, { status: 'draft', items }, { status: 'void', items }]))
      .toEqual({ owed: 1000, sent: 1, paid: 2000, paidCount: 2, drafts: 1 })
  })
  it('keeps a due date on its own day in every time zone', () => {
    const now = new Date(2026, 5, 12, 20, 0)
    expect(dueText('2026-06-12T00:00:00.000Z', now)).toEqual({ text: 'Due today', late: false })
    expect(dueText('2026-06-13T00:00:00.000Z', now)).toEqual({ text: 'Due tomorrow', late: false })
    expect(dueText('2026-06-11T00:00:00.000Z', now)).toEqual({ text: 'Due Jun 11', late: true })
    expect(dueText('2027-01-02T00:00:00.000Z', now)).toEqual({ text: 'Due Jan 2, 2027', late: false })
    expect(dueText(null, now)).toBeNull()
    expect(utcDay('2026-06-11T00:00:00.000Z')).toBe('2026-06-11')
    expect(utcDay(null)).toBe('')
  })
  it('never says nothing happened when it cannot know', () => {
    expect(failed('the payment was recorded', { status: 409, message: 'This invoice is already paid. Nothing was changed.' })).toBe('This invoice is already paid. Nothing was changed.')
    expect(failed('the payment was recorded', { status: 404, message: 'not found' })).toBe('This could not be found. Nothing was changed.')
    const unsure = "We couldn't confirm that the payment was recorded. Check it before you try again."
    expect(failed('the payment was recorded', new Error('Network request failed'))).toBe(unsure)
    expect(failed('the payment was recorded', { status: 500, message: 'boom' })).toBe(unsure)
    expect(failed('the payment link was made', { status: 502, message: 'Stripe answered 401' })).toBe('Stripe answered 401')
  })
})

describe('products, subscriptions, coupons and transactions on the phone', () => {
  it('shows money to the cent, like the website', () => {
    expect(exact(125050)).toBe('$1,250.50')
    expect(exact(5000)).toBe('$50.00')
  })
  it('prices read like the website', () => {
    expect(INTERVALS).toEqual(products.INTERVAL_OPTIONS.map((i) => ({ id: i.value, label: i.label })))
    for (const recurring_interval of ['day', 'week', 'month', 'year', null] as const)
      for (const type of ['one_time', 'recurring'] as const) {
        const p = { price_cents: 19900, type, recurring_interval }
        expect(priceText(p.price_cents, type === 'recurring' ? recurring_interval : null)).toBe(products.priceLabel(p))
      }
    expect(priceText(125000, 'month')).toBe(subscriptions.subscriptionAmountLabel({ amount_cents: 125000, billing_interval: 'month' }))
    for (const s of ['active', 'paused', 'canceled']) expect(subscriptionStatus(s)).toBe(subscriptions.subscriptionStatusMeta(s).label)
    for (const m of ['card', 'cash', 'bank_transfer', 'check', 'manual', 'other', 'wire_transfer']) expect(methodName(m)).toBe(transactions.methodLabel(m))
  })
  it('coupons read like the website', () => {
    const now = new Date('2026-06-12T12:00:00Z')
    const c = { discount_type: 'percent', discount_value: 25, status: 'active', max_redemptions: null, times_redeemed: 14, expires_at: null } as const
    for (const change of [{}, { discount_type: 'fixed', discount_value: 5000 }, { max_redemptions: 14 }, { max_redemptions: 100 }, { expires_at: '2026-06-01T00:00:00Z' }, { status: 'archived' }]) {
      const one = { ...c, ...change } as never
      expect(couponLabel(one)).toBe(coupons.couponDiscountLabel(one))
      expect(couponUsage(one)).toBe(coupons.couponUsageLabel(one))
      const status = (one as { status: string }).status
      expect(couponState(one, now)).toBe(coupons.couponBlockReason(one, now.toISOString()) ?? coupons.couponStatusMeta(status).label)
    }
  })
  it('reads a typed coupon, and says what is wrong', () => {
    const typed = { code: ' summer25 ', type: 'percent', value: '25', limit: '', about: '', until: '' }
    expect(couponToSave(typed)).toEqual({ code: 'summer25', discountType: 'percent', discountValue: 25, maxRedemptions: null, description: null, expiresAt: null })
    expect(couponToSave({ ...typed, type: 'fixed', value: '$1,000', limit: '9', about: ' Sale ' })).toMatchObject({ discountType: 'fixed', discountValue: 100000, maxRedemptions: 9, description: 'Sale' })
    expect(couponToSave({ ...typed, code: ' ' })).toBe('Give it a code.')
    expect(couponToSave({ ...typed, value: '101' })).toBe('A percent off has to be a whole number from 1 to 100.')
    expect(couponToSave({ ...typed, value: '2.5' })).toBe('A percent off has to be a whole number from 1 to 100.')
    expect(couponToSave({ ...typed, type: 'fixed', value: '0' })).toBe('Enter the amount off.')
    expect(couponToSave({ ...typed, limit: '1.5' })).toBe('The limit has to be a whole number, or empty for no limit.')
  })
  it('a coupon works through the end of its last day', () => {
    expect(new Date(endOfDay('2026-06-30')).getTime()).toBe(new Date(2026, 5, 30, 23, 59, 59).getTime())
    expect(couponToSave({ code: 'A', type: 'percent', value: '5', limit: '', about: '', until: '2026-06-30' })).toMatchObject({ expiresAt: endOfDay('2026-06-30') })
  })
})

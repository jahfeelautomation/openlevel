import { nanoid } from 'nanoid'
import { invoiceTotalCents } from '../lib/invoice-math'
import { LocationScopedRepo } from './base-repo'
import { CONTACT_NAME } from './contact-name'

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'void'

/** One billable line. `unit_amount` is in cents, like every money value here. */
export interface InvoiceItem {
  description: string
  quantity: number
  unit_amount: number
}

export interface Invoice {
  id: string
  location_id: string
  contact_id: string | null
  number: string
  status: string
  currency: string
  items: InvoiceItem[]
  notes: string | null
  issued_at: string | null
  due_at: string | null
  paid_at: string | null
  payment_method: string | null
  checkout_provider: string | null
  checkout_external_id: string | null
  checkout_url: string | null
  provider_payment_id: string | null
  created_at: string
  updated_at: string
}

export type NamedInvoice = Invoice & { contact_name: string | null }

/** Why a processor's payment could not be applied to its invoice. */
export type PaymentReviewReason = 'void' | 'already_paid' | 'currency' | 'amount'

/** A payment a person needs to check. Code never applies one of these. */
export interface PaymentReview {
  id: string
  invoice_id: string
  provider: string
  payment_id: string
  amount_cents: number | null
  currency: string | null
  reason: PaymentReviewReason
  created_at: string
}

export interface PaymentReviewInput {
  invoiceId: string
  provider: string
  paymentId: string
  amountCents: number | null
  currency: string | null
  reason: PaymentReviewReason
}

/** Only an open invoice can change. `paid_at` is checked too, because an older
 *  paid invoice could be sent again, which left it looking unpaid. */
const OPEN = "status IN ('draft','sent') AND paid_at IS NULL"

/** The same rule as OPEN, for an invoice already read. */
export function isOpenInvoice(invoice: Invoice): boolean {
  return (invoice.status === 'draft' || invoice.status === 'sent') && !invoice.paid_at
}

export interface InvoiceInput {
  number: string
  contactId?: string | null
  status?: InvoiceStatus
  currency?: string
  items?: InvoiceItem[]
  notes?: string | null
  issuedAt?: string | null
  dueAt?: string | null
}

export interface InvoicePatch {
  contactId?: string | null
  number?: string
  currency?: string
  items?: InvoiceItem[]
  notes?: string | null
  dueAt?: string | null
}

/**
 * Invoices for one location. The money total is never stored — it is derived
 * from `items` (see invoice-math.ts) so the line items are the single source of
 * truth and the figure can't drift. Status flows draft -> sent -> paid, with
 * `void` as an escape hatch. Saving a payment is bookkeeping only: it records
 * that the customer paid, it does not move money.
 */
export class InvoicesRepo extends LocationScopedRepo {
  list(): Promise<Invoice[]> {
    return this.scopedSelect<Invoice>('SELECT * FROM invoices ORDER BY created_at DESC')
  }

  /** The same list, with who each one is for. */
  listNamed(): Promise<NamedInvoice[]> {
    return this.db.query<NamedInvoice>(
      `SELECT t.*, ${CONTACT_NAME} FROM invoices t WHERE t.location_id = $1 ORDER BY t.created_at DESC, t.id`,
      [this.locationId],
    )
  }

  /**
   * Every invoice with a recorded payment, newest payment first. This is the
   * read model behind the Transactions ledger: a paid invoice IS a recorded
   * transaction, so the ledger reads straight off these rows rather than a second
   * money store that could drift. `paid_at IS NOT NULL` is the truth test — only
   * savePayment and recordPayment set it.
   */
  listPaid(): Promise<Invoice[]> {
    return this.scopedSelect<Invoice>(
      'SELECT * FROM invoices WHERE paid_at IS NOT NULL ORDER BY paid_at DESC',
    )
  }

  async get(id: string): Promise<Invoice | undefined> {
    const rows = await this.scopedSelect<Invoice>('SELECT * FROM invoices WHERE id=$2', [id])
    return rows[0]
  }

  /**
   * Next human invoice number for this location: INV-1001, INV-1002, ... derived
   * from the count so it reads sequentially. The unique (location, number) index
   * is the real guard against a collision.
   */
  async nextNumber(): Promise<string> {
    const rows = await this.scopedSelect<{ n: number }>('SELECT count(*)::int AS n FROM invoices')
    return `INV-${1001 + Number(rows[0]?.n ?? 0)}`
  }

  async create(input: InvoiceInput): Promise<Invoice> {
    const id = nanoid()
    const rows = await this.scopedWrite<Invoice>(
      `INSERT INTO invoices
         (id, location_id, contact_id, number, status, currency, items, notes, issued_at, due_at)
       VALUES ($2,$1,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        id,
        input.contactId ?? null,
        input.number,
        input.status ?? 'draft',
        input.currency ?? 'usd',
        JSON.stringify(input.items ?? []),
        input.notes ?? null,
        input.issuedAt ?? null,
        input.dueAt ?? null,
      ],
    )
    return rows[0]!
  }

  /**
   * Patch only the provided columns (items is json-encoded). Dynamic SET from
   * $2, always bumps updated_at, id pinned last. Returns undefined when nothing
   * was provided (no query issued), or when the invoice isn't open. Status
   * changes go through the dedicated transition methods below, not here.
   *
   * A checkout link is for one amount and currency, so really changing the items
   * or currency clears it in the same save. It stays in invoice_checkout_links.
   */
  async update(id: string, patch: InvoicePatch): Promise<Invoice | undefined> {
    const sets: string[] = []
    const extra: unknown[] = []
    const push = (col: string, value: unknown) => {
      extra.push(value)
      sets.push(`${col}=$${extra.length + 1}`) // +1 because $1 is the location
    }
    if (patch.contactId !== undefined) push('contact_id', patch.contactId)
    if (patch.number !== undefined) push('number', patch.number)
    const changed: string[] = []
    if (patch.currency !== undefined) {
      push('currency', patch.currency)
      changed.push(`currency IS DISTINCT FROM $${extra.length + 1}`)
    }
    if (patch.items !== undefined) {
      push('items', JSON.stringify(patch.items))
      changed.push(`items IS DISTINCT FROM $${extra.length + 1}::jsonb`)
    }
    if (patch.notes !== undefined) push('notes', patch.notes)
    if (patch.dueAt !== undefined) push('due_at', patch.dueAt)
    if (sets.length === 0) return undefined

    if (changed.length > 0) {
      for (const col of ['checkout_provider', 'checkout_external_id', 'checkout_url'])
        sets.push(`${col}=CASE WHEN ${changed.join(' OR ')} THEN NULL ELSE ${col} END`)
    }
    sets.push('updated_at=now()')
    extra.push(id)
    const idParam = extra.length + 1
    const rows = await this.scopedWrite<Invoice>(
      `UPDATE invoices SET ${sets.join(', ')} WHERE location_id=$1 AND id=$${idParam} AND ${OPEN} RETURNING *`,
      extra,
    )
    return rows[0]
  }

  /** Mark an open invoice sent; stamp issued_at the first time only. */
  async markSent(id: string): Promise<Invoice | undefined> {
    const rows = await this.scopedWrite<Invoice>(
      `UPDATE invoices SET status='sent', issued_at=COALESCE(issued_at, now()), updated_at=now()
       WHERE location_id=$1 AND id=$2 AND ${OPEN} RETURNING *`,
      [id],
    )
    return rows[0]
  }

  /**
   * Record that the customer paid, with no timeline entry. Only the seed uses
   * this. The routes use savePayment.
   */
  async recordPayment(id: string, method: string): Promise<Invoice | undefined> {
    const rows = await this.scopedWrite<Invoice>(
      `UPDATE invoices SET status='paid', paid_at=now(), payment_method=$2, updated_at=now()
       WHERE location_id=$1 AND id=$3 AND ${OPEN} RETURNING *`,
      [method, id],
    )
    return rows[0]
  }

  /**
   * Mark an invoice paid and log it on the timeline in one save, so it's both or
   * neither. This is bookkeeping: OpenLevel never charges a card or moves money.
   *
   * `invoice` is the copy the caller just checked. Nothing is saved, and this
   * returns undefined, if the invoice is no longer open, its items or currency
   * changed since then, or this processor payment was already sent to a person.
   * `processorPaymentId` is null when a person records the payment.
   */
  async savePayment(
    invoice: Invoice,
    method: string,
    processorPaymentId: string | null,
  ): Promise<Invoice | undefined> {
    const payload = { number: invoice.number, total_cents: invoiceTotalCents(invoice.items), method }
    const rows = await this.scopedWrite<Invoice>(
      `WITH paid AS (
         UPDATE invoices SET status='paid', paid_at=now(), payment_method=$2,
                provider_payment_id=$3, updated_at=now()
          WHERE location_id=$1 AND id=$4 AND ${OPEN}
            AND items=$5::jsonb AND currency=$6
            AND NOT EXISTS (
              SELECT 1 FROM invoice_payment_reviews r
               WHERE r.location_id=$1 AND r.provider=$2 AND r.payment_id=$3)
          RETURNING *
       ), logged AS (
         -- Names nobody (actor_type NULL): this save does not yet know who recorded the payment.
         INSERT INTO timeline_events (id, location_id, contact_id, type, ref_table, ref_id, payload)
         SELECT $7, location_id, contact_id, 'payment_received', 'invoices', id, $8::jsonb
           FROM paid WHERE contact_id IS NOT NULL
       )
       SELECT * FROM paid`,
      [
        method,
        processorPaymentId,
        invoice.id,
        JSON.stringify(invoice.items),
        invoice.currency,
        nanoid(),
        JSON.stringify(payload),
      ],
    )
    return rows[0]
  }

  /**
   * Save a checkout link made inside the location's own processor account. It
   * always goes in the list of links, so a payment through it can be matched.
   *
   * It becomes the invoice's current link only if the invoice is still open and
   * its items, currency and current link still match `invoice`, the copy the link
   * was made from. If they don't, this returns undefined. That lets a new link
   * replace an expired one, but not one another request just saved.
   */
  async saveCheckoutLink(
    invoice: Invoice,
    link: { provider: string; externalId: string; url: string },
  ): Promise<Invoice | undefined> {
    const rows = await this.scopedWrite<Invoice>(
      `WITH link AS (
         INSERT INTO invoice_checkout_links (location_id, provider, external_id, invoice_id)
         VALUES ($1,$2,$3,$5) ON CONFLICT DO NOTHING
       )
       UPDATE invoices SET checkout_provider=$2, checkout_external_id=$3, checkout_url=$4, updated_at=now()
        WHERE location_id=$1 AND id=$5 AND ${OPEN}
          AND items=$6::jsonb AND currency=$7 AND checkout_external_id IS NOT DISTINCT FROM $8
        RETURNING *`,
      [
        link.provider,
        link.externalId,
        link.url,
        invoice.id,
        JSON.stringify(invoice.items),
        invoice.currency,
        invoice.checkout_external_id,
      ],
    )
    return rows[0]
  }

  /** The invoice a checkout link was made for, including older links. The webhook
   *  URL names the location, so another location's link can never match. */
  async findByCheckoutLink(provider: string, externalId: string): Promise<Invoice | undefined> {
    const rows = await this.scopedSelect<Invoice>(
      `SELECT * FROM invoices WHERE id=(
         SELECT l.invoice_id FROM invoice_checkout_links l
          WHERE l.location_id=$1 AND l.provider=$2 AND l.external_id=$3)`,
      [provider, externalId],
    )
    return rows[0]
  }

  /** Save a payment for a person to check. False if it was already saved. */
  async addPaymentReview(input: PaymentReviewInput): Promise<boolean> {
    const rows = await this.scopedWrite(
      `INSERT INTO invoice_payment_reviews
         (id, location_id, invoice_id, provider, payment_id, amount_cents, currency, reason)
       VALUES ($2,$1,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (location_id, provider, payment_id) DO NOTHING RETURNING id`,
      [
        nanoid(),
        input.invoiceId,
        input.provider,
        input.paymentId,
        Number.isSafeInteger(input.amountCents) ? input.amountCents : null,
        input.currency,
        input.reason,
      ],
    )
    return rows.length > 0
  }

  /** Whether this payment was ever sent to a person, checked or not. */
  async hasPaymentReview(provider: string, paymentId: string): Promise<boolean> {
    const rows = await this.scopedSelect(
      'SELECT id FROM invoice_payment_reviews WHERE provider=$2 AND payment_id=$3',
      [provider, paymentId],
    )
    return rows.length > 0
  }

  /** Payments a person hasn't checked yet, newest first. Postgres returns bigint
   *  as text, so the amount is read as a number. */
  listPaymentReviews(): Promise<PaymentReview[]> {
    return this.scopedSelect<PaymentReview>(
      `SELECT id, invoice_id, provider, payment_id, amount_cents::float8 AS amount_cents,
              currency, reason, created_at
         FROM invoice_payment_reviews WHERE checked_at IS NULL ORDER BY created_at DESC`,
    )
  }

  /** Hide a payment a person has checked. The row stays, so code still can't
   *  apply that payment. False if it isn't on this invoice. */
  async checkPaymentReview(invoiceId: string, reviewId: string): Promise<boolean> {
    const rows = await this.scopedWrite(
      `UPDATE invoice_payment_reviews SET checked_at=COALESCE(checked_at, now())
       WHERE location_id=$1 AND invoice_id=$2 AND id=$3 RETURNING id`,
      [invoiceId, reviewId],
    )
    return rows.length > 0
  }

  async setStatus(id: string, status: InvoiceStatus): Promise<Invoice | undefined> {
    const rows = await this.scopedWrite<Invoice>(
      `UPDATE invoices SET status=$2, updated_at=now()
       WHERE location_id=$1 AND id=$3 AND ${OPEN} RETURNING *`,
      [status, id],
    )
    return rows[0]
  }
}

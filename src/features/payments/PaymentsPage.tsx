import { ArrowLeft, CheckCircle2, Link2, Plus, Receipt, Send } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import { ApiError, type Contact, type Invoice, type Location, type PaymentReview, api } from '../../lib/api'
import { cn, dateInputValue, formatMoney, formatMoneyExact, formatPhone } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { InvoiceEditor, type InvoiceDraft } from './InvoiceEditor'
import { InvoiceView } from './InvoiceView'
import { RecordPaymentDialog } from './RecordPaymentDialog'
import {
  type InvoiceAction,
  dueLabel,
  failureText,
  invoiceTotalCents,
  reviewText,
  statusMeta,
} from './payments-meta'

function readBrandColor(loc: Location | null): string {
  const c = loc?.branding.color
  return typeof c === 'string' ? c : '#4f46e5'
}

function draftFromInvoice(inv: Invoice): InvoiceDraft {
  return {
    contactId: inv.contact_id ?? '',
    items: inv.items,
    notes: inv.notes ?? '',
    // Read the due date off the stored timestamp WITHOUT a tz shift, so the
    // editor shows the day that was set and re-saving never walks it backward.
    dueAt: dateInputValue(inv.due_at),
  }
}

/**
 * Payments — invoices billed to contacts. A KPI band of real aggregates over the
 * top, then three panes: the invoice list (left), the live invoice document
 * (center) with Send / Record-payment / Void actions, and the line-item editor
 * (right). Every figure — KPIs, line totals, grand total — is DERIVED from the
 * stored line items, never faked. Recording a payment is bookkeeping only:
 * OpenLevel marks what the customer already paid, it never charges a card.
 *
 * The server decides if a change is allowed. If it says no, or never answers,
 * this screen says so and loads the latest invoices. The rules are in
 * workflows/invoice-payments/CONTEXT.md.
 */
export function PaymentsPage() {
  const { current } = useTenant()
  const loc = current?.id
  const brandColor = readBrandColor(current)
  const locationName = current?.name ?? 'OpenLevel'

  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [reviews, setReviews] = useState<PaymentReview[]>([])
  const [contacts, setContacts] = useState<Contact[]>([])
  const [listStatus, setListStatus] = useState<'loading' | 'ready' | 'empty' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const [draft, setDraft] = useState<InvoiceDraft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [doing, setDoing] = useState<InvoiceAction | null>(null)
  const [recording, setRecording] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  // The open invoice changed on the server while the person had unsaved edits.
  const [stale, setStale] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const acting = doing !== null

  // State can be out of date inside a slow request. These refs aren't.
  const busy = useRef(false)
  const locRef = useRef(loc)
  const selectedRef = useRef(selectedId)
  // Unsaved edits, and which invoice the editor last showed.
  const dirtyRef = useRef(false)
  const shownRef = useRef<string | null>(null)

  // Invoices + contacts for this location. Contacts power the bill-to picker and
  // the names shown on each row.
  useEffect(() => {
    locRef.current = loc
    setNotice(null)
    setRecording(false)
    if (!loc) return
    let active = true
    setListStatus('loading')
    Promise.all([api.invoices(loc), api.contacts(loc)])
      .then(([inv, con]) => {
        if (!active) return
        setInvoices(inv.invoices)
        setReviews(inv.paymentReviews)
        setContacts(con.contacts)
        setListStatus(inv.invoices.length > 0 ? 'ready' : 'empty')
        setSelectedId((prev) =>
          prev && inv.invoices.some((i) => i.id === prev) ? prev : (inv.invoices[0]?.id ?? null),
        )
      })
      .catch(() => active && setListStatus('failed'))
    return () => {
      active = false
    }
  }, [loc, attempt])

  const selected = invoices.find((i) => i.id === selectedId) ?? null

  // Mirror the selected invoice into an editable draft (resets on reselect/save).
  // If the open invoice changes on the server while the person has unsaved
  // edits, keep the edits and say so. If it can't be edited any more, drop
  // them and say why. Leave the notice alone otherwise, so it stays after the
  // latest invoices load.
  useEffect(() => {
    const sameOne = shownRef.current === selectedId
    shownRef.current = selectedId
    selectedRef.current = selectedId
    if (sameOne && selected && dirtyRef.current) {
      if (selected.status === 'draft' || selected.status === 'sent') {
        setStale(selected.number)
        return
      }
      const msg = `${selected.number} was ${selected.status === 'paid' ? 'paid' : 'voided'} while you were editing. Your unsaved changes were dropped.`
      setNotice((n) => (n ? `${n} ${msg}` : msg))
    }
    dirtyRef.current = false
    setStale(null)
    setDraft(selected ? draftFromInvoice(selected) : null)
    setDirty(false)
    setCopied(false)
  }, [selectedId, selected])

  // Throw away unsaved edits and show the invoice as it's saved now.
  function loadLatest() {
    dirtyRef.current = false
    setStale(null)
    setDraft(selected ? draftFromInvoice(selected) : null)
    setDirty(false)
  }

  const contactName = useMemo(() => {
    const byId = new Map(contacts.map((c) => [c.id, c]))
    return (id: string | null): string | null => {
      if (!id) return null
      const c = byId.get(id)
      if (!c) return null
      return c.name ?? formatPhone(c.phones[0]) ?? 'Unknown'
    }
  }, [contacts])

  // KPI band — all derived from the real rows we loaded.
  const kpis = useMemo(() => {
    const sum = (s: string) =>
      invoices.filter((i) => i.status === s).reduce((a, i) => a + invoiceTotalCents(i.items), 0)
    const count = (s: string) => invoices.filter((i) => i.status === s).length
    return {
      outstanding: sum('sent'),
      outstandingCount: count('sent'),
      paid: sum('paid'),
      paidCount: count('paid'),
      draftCount: count('draft'),
    }
  }, [invoices])

  const editable = selected ? selected.status === 'draft' || selected.status === 'sent' : false

  function upsert(inv: Invoice) {
    // This is the person's own change, so the editor can show it.
    if (inv.id === selectedRef.current) dirtyRef.current = false
    setInvoices((prev) => prev.map((i) => (i.id === inv.id ? inv : i)))
  }

  function choose(id: string | null) {
    setNotice(null)
    setSelectedId(id)
  }

  // Load the latest invoices. An invoice that hasn't changed keeps its object,
  // so loading doesn't clear unsaved edits to it.
  async function reload(at: string) {
    const r = await api.invoices(at)
    if (at !== locRef.current) return
    setInvoices((prev) =>
      r.invoices.map((next) => {
        const old = prev.find((i) => i.id === next.id)
        return old && JSON.stringify(old) === JSON.stringify(next) ? old : next
      }),
    )
    setReviews(r.paymentReviews)
    setListStatus(r.invoices.length > 0 ? 'ready' : 'empty')
    setSelectedId((prev) => (r.invoices.some((i) => i.id === prev) ? prev : null))
  }

  // Run one change at a time. The ref stops a second click that lands before
  // the buttons turn off.
  async function change(
    action: InvoiceAction,
    number: string | null,
    run: (at: string) => Promise<void>,
  ) {
    if (!loc || busy.current) return
    busy.current = true
    setDoing(action)
    setNotice(null)
    try {
      await run(loc)
    } catch (e) {
      await explain(action, number, loc, e)
    } finally {
      busy.current = false
      setDoing(null)
    }
  }

  // Say what went wrong, then load the latest invoices. After a failed save,
  // only reload if the server refused it, so the person's edits stay.
  async function explain(action: InvoiceAction, number: string | null, at: string, e: unknown) {
    if (at !== locRef.current) return
    const text = `${number ? `${number}: ` : ''}${failureText(action, e)}`
    setRecording(false)
    setNotice(text)
    const refused = e instanceof ApiError && (e.status === 404 || e.status === 409)
    if (action === 'save' && !refused) return
    try {
      await reload(at)
    } catch {
      if (at === locRef.current)
        setNotice(`${text} We couldn't load the latest invoices. Refresh the page to see them.`)
    }
  }

  async function handleNew() {
    await change('create', null, async (at) => {
      const r = await api.createInvoice(at, {})
      if (at !== locRef.current) return
      setInvoices((prev) => [r.invoice, ...prev])
      setListStatus('ready')
      setSelectedId(r.invoice.id)
    })
  }

  async function handleSave() {
    if (!selected || !draft) return
    const { id, number } = selected
    await change('save', number, async (at) => {
      const r = await api.updateInvoice(at, id, {
        contactId: draft.contactId || null,
        items: draft.items,
        notes: draft.notes.trim() || null,
        dueAt: draft.dueAt || null,
      })
      // This resets the editor, but only if this invoice is still selected.
      upsert(r.invoice)
    })
  }

  async function handleSend() {
    if (!selected) return
    const { id, number } = selected
    await change('send', number, async (at) => upsert((await api.sendInvoice(at, id)).invoice))
  }

  async function handleRecord(method: string) {
    if (!selected) return
    const { id, number } = selected
    await change('record', number, async (at) => {
      upsert((await api.recordInvoicePayment(at, id, method)).invoice)
      setRecording(false)
    })
  }

  async function handleVoid() {
    if (!selected) return
    const { id, number } = selected
    await change('void', number, async (at) => upsert((await api.voidInvoice(at, id)).invoice))
  }

  // Mint a hosted checkout link inside the location's OWN processor account.
  // A 409 carries the honest reason (usually: no processor connected yet).
  async function handleCheckoutLink() {
    if (!selected) return
    const { id, number } = selected
    await change('link', number, async (at) => {
      const r = await api.createCheckoutLink(at, id)
      upsert(r.invoice)
      // Don't copy this link if another invoice is open now.
      if (selectedRef.current === id) await copyToClipboard(r.checkoutUrl)
    })
  }

  async function handleChecked(review: PaymentReview) {
    if (!selected) return
    await change('check', selected.number, async (at) => {
      await api.checkPaymentReview(at, review.invoice_id, review.id)
      setReviews((prev) => prev.filter((r) => r.id !== review.id))
    })
  }

  async function copyToClipboard(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // Clipboard can be unavailable (permissions, http) — the link is still
      // visible on the invoice, so this is best-effort only.
    }
  }

  if (listStatus === 'loading') return <PageSpinner />

  // Don't show "No invoices" or zero totals when the invoices never loaded.
  if (listStatus === 'failed')
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center p-6 text-center">
        <Receipt className="h-7 w-7 text-slate-300" />
        <p className="mt-2 text-sm font-medium text-slate-900">We couldn't load your invoices.</p>
        <p className="mt-1 text-sm text-slate-500">Nothing was changed. Check your connection and try again.</p>
        <Button className="mt-4" size="sm" onClick={() => setAttempt((a) => a + 1)}>
          Try again
        </Button>
      </div>
    )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* KPI band — honest aggregates over the loaded invoices.
          2-up on phones (Drafts wraps to row 2), 3-up on desktop. */}
      <div className="grid grid-cols-2 gap-px border-b border-slate-200 bg-slate-200 lg:grid-cols-3">
        <Kpi label="Outstanding" value={formatMoney(kpis.outstanding)} sub={`${kpis.outstandingCount} sent`} />
        <Kpi label="Paid" value={formatMoney(kpis.paid)} sub={`${kpis.paidCount} invoice${kpis.paidCount === 1 ? '' : 's'}`} accent />
        <Kpi label="Drafts" value={String(kpis.draftCount)} sub="not yet sent" />
      </div>

      {/* Why the last change didn't work. It sits above the panes, so phones
          show it whether the list or an invoice is open. */}
      {notice ? (
        <div
          role="alert"
          className="border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-sm text-amber-900"
        >
          {notice}
          {/no payment provider|not connected|not configured/i.test(notice) ? (
            <>
              {' '}
              <Link to="/settings/payments" className="font-semibold underline">
                Connect a processor in Settings
              </Link>
            </>
          ) : null}
        </div>
      ) : null}

      {stale && editable && selected?.number === stale ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-sky-200 bg-sky-50 px-5 py-2.5 text-sm text-sky-900"
        >
          <span className="min-w-0 flex-1">
            {stale} changed while you were editing. Your changes are still here and aren't saved. Save keeps
            your version, or load the latest to drop your changes.
          </span>
          <Button size="sm" variant="outline" disabled={acting} onClick={loadLatest}>
            Load latest
          </Button>
        </div>
      ) : null}

      {/* Three-pane layout: on mobile only ONE pane is visible at a time.
          List is shown when nothing is selected; center+right when selected. */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left rail — invoice list */}
        <div
          className={cn(
            'w-full flex-col border-r border-slate-200 bg-white lg:flex lg:w-72 lg:shrink-0',
            selectedId ? 'hidden' : 'flex',
          )}
        >
          <div className="flex items-center justify-between px-4 pb-2.5 pt-4">
            <h2 className="text-sm font-semibold text-slate-900">Invoices</h2>
            <Button size="sm" disabled={acting} onClick={() => void handleNew()}>
              <Plus className="h-4 w-4" />
              New
            </Button>
          </div>
          <div className="ol-scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
            {listStatus === 'empty' ? (
              <div className="px-3 py-10 text-center">
                <Receipt className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-sm text-slate-500">No invoices yet.</p>
                <p className="text-xs text-slate-400">Create one to bill a contact.</p>
              </div>
            ) : (
              invoices.map((inv) => (
                <InvoiceRow
                  key={inv.id}
                  invoice={inv}
                  contactName={contactName(inv.contact_id)}
                  active={inv.id === selectedId}
                  toCheck={reviews.some((r) => r.invoice_id === inv.id)}
                  onClick={() => choose(inv.id)}
                />
              ))
            )}
          </div>
        </div>

        {/* Center + right — stacked on mobile, side-by-side on desktop.
            Hidden on mobile when no invoice is selected (list is shown instead). */}
        <div
          className={cn(
            'min-w-0 flex-1 flex-col lg:flex lg:flex-row',
            selectedId ? 'flex' : 'hidden',
          )}
        >
          {/* Mobile back affordance */}
          <button
            type="button"
            onClick={() => choose(null)}
            className="flex items-center gap-1.5 border-b border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 lg:hidden"
          >
            <ArrowLeft className="h-4 w-4" />
            All invoices
          </button>

          {/* Center — invoice document + actions */}
          <div className="flex min-w-0 flex-1 flex-col bg-slate-50">
            {selected && draft ? (
              <>
                {/* Toolbar — wraps on phones so no button is clipped */}
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <h1 className="truncate font-mono text-base font-semibold text-slate-900">
                      {selected.number}
                    </h1>
                    <Badge variant={statusMeta(selected.status).badge}>
                      {statusMeta(selected.status).label}
                    </Badge>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {selected.status === 'draft' && (
                      <Button
                        size="sm"
                        disabled={acting || dirty || draft.items.length === 0}
                        title={
                          dirty
                            ? 'Save your changes first'
                            : draft.items.length === 0
                              ? 'Add a line item first'
                              : undefined
                        }
                        onClick={() => void handleSend()}
                      >
                        <Send className="h-4 w-4" />
                        {doing === 'send' ? 'Sending…' : 'Send invoice'}
                      </Button>
                    )}
                    {selected.status === 'sent' && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={acting || dirty}
                          title={
                            dirty
                              ? 'Save your changes first'
                              : selected.checkout_url
                                ? 'Copy the hosted checkout link'
                                : 'Create a hosted checkout link in your processor account'
                          }
                          onClick={() =>
                            selected.checkout_url
                              ? void copyToClipboard(selected.checkout_url)
                              : void handleCheckoutLink()
                          }
                        >
                          <Link2 className="h-4 w-4" />
                          {copied
                            ? 'Link copied'
                            : selected.checkout_url
                              ? 'Copy pay link'
                              : doing === 'link'
                                ? 'Creating…'
                                : 'Payment link'}
                        </Button>
                        <Button
                          size="sm"
                          disabled={acting || dirty}
                          title={dirty ? 'Save your changes first' : undefined}
                          onClick={() => setRecording(true)}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          Record payment
                        </Button>
                      </>
                    )}
                    {editable && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={acting || dirty}
                        onClick={() => void handleVoid()}
                      >
                        Void
                      </Button>
                    )}
                  </div>
                </header>

                {reviews
                  .filter((r) => r.invoice_id === selected.id)
                  .map((r) => (
                    <div
                      key={r.id}
                      className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-3"
                    >
                      <div className="min-w-0 flex-1 text-sm text-amber-900">
                        <p className="font-semibold">Payment to check</p>
                        <p>{reviewText(r)}</p>
                        <p className="break-all text-xs">Payment ID: {r.payment_id}</p>
                        <p className="text-xs">
                          Marking it checked only hides this message. It doesn't change the invoice
                          or the payment.
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={acting}
                        onClick={() => void handleChecked(r)}
                      >
                        Mark checked
                      </Button>
                    </div>
                  ))}

                <div className="ol-scroll min-h-0 flex-1 overflow-y-auto p-4 lg:p-8">
                  <InvoiceView
                    number={selected.number}
                    locationName={locationName}
                    contactName={contactName(draft.contactId || null)}
                    items={draft.items}
                    notes={draft.notes.trim() || null}
                    dueLabel={dueLabel(draft.dueAt || null)?.text ?? null}
                    issuedAt={selected.issued_at}
                    paidAt={selected.paid_at}
                    paymentMethod={selected.payment_method}
                    brandColor={brandColor}
                  />
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center px-6 text-center">
                <div>
                  <Receipt className="mx-auto h-9 w-9 text-slate-300" />
                  <p className="mt-3 text-sm font-medium text-slate-600">No invoice selected</p>
                  <p className="mt-1 text-sm text-slate-400">
                    Pick an invoice on the left, or create a new one.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Right — editor (when editable) or a locked note */}
          {selected && draft && editable ? (
            <InvoiceEditor
              draft={draft}
              contacts={contacts}
              dirty={dirty}
              saving={doing === 'save'}
              busy={acting}
              onChange={(next) => {
                dirtyRef.current = true
                setDraft(next)
                setDirty(true)
              }}
              onSave={handleSave}
            />
          ) : (
            <div className="flex w-full items-center justify-center border-t border-slate-200 bg-white p-6 text-center text-sm text-slate-400 lg:w-80 lg:shrink-0 lg:border-l lg:border-t-0">
              {selected
                ? `This invoice is ${statusMeta(selected.status).label.toLowerCase()} and can't be edited.`
                : 'Select an invoice to edit it.'}
            </div>
          )}
        </div>
      </div>

      {recording && selected && (
        <RecordPaymentDialog
          number={selected.number}
          totalCents={invoiceTotalCents(draft?.items ?? selected.items)}
          saving={doing === 'record'}
          onCancel={() => setRecording(false)}
          onConfirm={(method) => void handleRecord(method)}
        />
      )}
    </div>
  )
}

function Kpi({
  label,
  value,
  sub,
  accent,
}: {
  label: string
  value: string
  sub: string
  accent?: boolean
}) {
  return (
    <div className="bg-white px-5 py-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className={cn('mt-0.5 text-xl font-bold tabular-nums', accent ? 'text-emerald-600' : 'text-slate-900')}>
        {value}
      </p>
      <p className="text-xs text-slate-400">{sub}</p>
    </div>
  )
}

function InvoiceRow({
  invoice,
  contactName,
  active,
  toCheck,
  onClick,
}: {
  invoice: Invoice
  contactName: string | null
  active: boolean
  toCheck: boolean
  onClick: () => void
}) {
  const meta = statusMeta(invoice.status)
  const due = dueLabel(invoice.due_at)
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full rounded-lg px-3 py-2.5 text-left transition-colors',
        active ? 'bg-brand-50 ring-1 ring-brand-200' : 'hover:bg-slate-50',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-xs font-semibold text-slate-700">
          {invoice.number}
        </span>
        <Badge variant={meta.badge}>{meta.label}</Badge>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium text-slate-900">
          {contactName ?? <span className="text-slate-400">No contact</span>}
        </span>
        <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
          {formatMoneyExact(invoiceTotalCents(invoice.items))}
        </span>
      </div>
      {invoice.status !== 'paid' && invoice.status !== 'void' && due && (
        <p className={cn('mt-0.5 text-xs', due.overdue ? 'text-rose-500' : 'text-slate-400')}>
          {due.text}
        </p>
      )}
      {toCheck && <p className="mt-0.5 text-xs font-semibold text-amber-700">Payment to check</p>}
    </button>
  )
}

import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { Day } from '@/components/day'
import { Lines, Total } from '@/components/lines'
import { names, sure } from '@/components/payments/parts'
import { PickContact } from '@/components/pick-contact'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Card, Choices, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useKeepChanges } from '@/components/use-keep-changes'
import { api } from '@/lib/api'
import { dueText, exact, type Invoice, invoiceBlock, invoiceItems, invoiceStatus, methodName, METHODS, type Review, reviewText, utcDay } from '@/lib/payments'
import { personName } from '@/lib/people'
import { addUp, type LineDraft, lineDrafts } from '@/lib/selling'

interface Draft { contact: { id: string; name: string } | null; lines: LineDraft[]; notes: string; due: string }
interface Data { invoice: Invoice; reviews: Review[]; people: Record<string, string> }

const WHERE: Record<string, string> = {
  draft: 'Not sent yet.',
  sent: 'Waiting to be paid.',
  void: 'This invoice was cancelled and cannot be changed.',
}

/** One invoice: write it, send it, get paid, and mark it paid (PaymentsPage.tsx). */
export default function InvoiceScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `invoices/${id}`
  const on = useLoad<Data>(async () => {
    const [{ invoice }, { paymentReviews }, people] = await Promise.all([api.get(loc, path), api.get(loc, 'invoices'), names(loc)])
    return { invoice, reviews: paymentReviews.filter((r: Review) => r.invoice_id === id), people }
  }, [loc, path])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [picking, setPicking] = useState(false)
  const [method, setMethod] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  useKeepChanges(!!draft)

  const invoice = on.data?.invoice
  const who = invoice?.contact_id ? { id: invoice.contact_id, name: on.data?.people[invoice.contact_id] ?? 'A contact' } : null
  const now: Draft | null = draft ?? (invoice ? { contact: who, lines: lineDrafts({ line_items: invoice.items }), notes: invoice.notes ?? '', due: utcDay(invoice.due_at) } : null)
  const set = (change: Partial<Draft>) => now && setDraft({ ...now, ...change })
  const items = now && invoiceItems(now.lines)
  const editable = invoice?.status === 'draft' || invoice?.status === 'sent'
  const block = invoiceBlock(!!draft, now?.lines.length ?? 0)
  const due = invoice?.status === 'sent' ? dueText(invoice.due_at) : null

  // Look again either way: after an answer that got lost, the invoice itself says what happened.
  const run = async (what: string, work: () => Promise<unknown>) => {
    const ok = await act(() => sure(what, work()))
    await on.reload()
    return ok
  }
  const save = async () => {
    if (!now || !items) return
    const body = { contactId: now.contact?.id ?? null, items, notes: now.notes.trim() || null, dueAt: now.due || null }
    if (await run('the invoice was saved', () => api.change(loc, 'PATCH', path, body))) setDraft(null)
  }
  const send = () =>
    popUp('Mark this invoice as sent?', 'OpenLevel does not text or email it for you. After this you can make a payment link and share it.', [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Mark as sent', onPress: () => void run('the invoice was sent', () => api.change(loc, 'POST', `${path}/send`)) },
    ])
  const cancel = () =>
    popUp('Void this invoice?', 'It can never be changed or paid after this.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Void it', style: 'destructive', onPress: () => void run('the invoice was voided', () => api.change(loc, 'POST', `${path}/void`)) },
    ])
  const record = async () => {
    if (await run('the payment was recorded', () => api.change(loc, 'POST', `${path}/record-payment`, { method }))) setMethod(null)
  }

  return (
    <Screen title={invoice?.number ?? 'Invoice'} on={on}>
      {invoice && now && (
        <>
          <Card>
            <View className="flex-row items-start justify-between">
              <View className="flex-1 pr-3">
                <Text className="text-base font-bold text-ink">{invoiceStatus(invoice.status)}</Text>
                <Text className={`text-xs ${due?.late ? 'text-rose-600' : 'text-slate-500'}`}>
                  {invoice.status === 'paid'
                    ? `Paid by ${methodName(invoice.payment_method ?? '').toLowerCase()}${invoice.paid_at ? ` on ${new Date(invoice.paid_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}.`
                    : due ? `${due.text}${due.late ? '. This is late.' : '.'}` : WHERE[invoice.status]}
                </Text>
              </View>
              <Text className="text-xl font-bold text-ink">{exact(addUp(invoice.items))}</Text>
            </View>
            {invoice.status === 'draft' && <Button className="mt-3" title="Mark as sent" busy={busy} disabled={!!block} onPress={send} />}
            {invoice.status === 'sent' && (
              <>
                <Button className="mt-3" title="Record a payment" busy={busy} disabled={!!block} onPress={() => { clear(); setMethod('card') }} />
                {invoice.checkout_url ? (
                  <View className="mt-3"><ShareLink url={invoice.checkout_url} /></View>
                ) : (
                  <Button className="mt-2" title="Make a payment link" tone="quiet" busy={busy} disabled={!!block} onPress={() => void run('the payment link was made', () => api.change(loc, 'POST', `${path}/checkout-link`))} />
                )}
              </>
            )}
            {editable && !!block && <Text className="mt-2 text-xs text-slate-500">{block}</Text>}
            {who && <Button className="mt-2" title="Open contact" tone="quiet" onPress={() => router.push(`/contact/${who.id}`)} />}
          </Card>
          {method === null && <Problem text={problem} />}
          {on.data?.reviews.map((review) => (
            <Card key={review.id} className="bg-amber-50">
              <Text className="text-sm text-ink">{reviewText(review)}</Text>
              <Text className="mb-3 mt-1 text-xs text-slate-600">Marking it checked only hides this message. It does not change the invoice or the payment.</Text>
              <Button title="Mark checked" tone="quiet" busy={busy} onPress={() => void run('this was marked checked', () => api.change(loc, 'POST', `${path}/payment-reviews/${review.id}/checked`))} />
            </Card>
          ))}
          {editable ? (
            <>
              <Heading>Who it is for</Heading>
              <Row title={now.contact?.name ?? 'No contact'} detail="Tap to change" onPress={() => setPicking(true)} />
              <Heading>What it is for</Heading>
              <Lines list={now.lines} onChange={(lines) => set({ lines })} whole />
              <Total cents={items && addUp(items)} wrong="Each line needs words, a whole number and a price" />
              <Day label="Due" none="No due date" value={now.due} onChange={(day) => set({ due: day })} />
              <Field label="Notes" value={now.notes} onChangeText={(notes) => set({ notes })} multiline />
              <Button title={draft ? 'Save changes' : 'Saved'} busy={busy} disabled={!draft || !items} onPress={() => void save()} />
              <Button className="mt-2" title="Void invoice" tone="quiet" busy={busy} disabled={!!draft} onPress={cancel} />
            </>
          ) : (
            <Card>
              {who && <Text className="mb-2 text-sm font-bold text-ink">{who.name}</Text>}
              {invoice.items.map((line, at) => (
                <View key={at} className="flex-row border-t border-slate-200 py-3">
                  <Text className="flex-1 pr-3 text-sm text-ink">{line.description}{line.quantity === 1 ? '' : ` × ${line.quantity}`}</Text>
                  <Text className="text-sm font-bold text-ink">{exact(line.quantity * line.unit_amount)}</Text>
                </View>
              ))}
              <Total cents={addUp(invoice.items)} />
              {!!invoice.notes && <Text className="text-xs text-slate-500">{invoice.notes}</Text>}
            </Card>
          )}
          <PickContact open={picking} locationId={loc} onClose={() => setPicking(false)} onPick={(c) => { set({ contact: { id: c.id, name: personName(c) } }); setPicking(false) }} />
          <Sheet open={method !== null} title="Record a payment" onClose={() => setMethod(null)}>
            <Text className="mb-3 text-sm text-slate-600">{`${exact(addUp(invoice.items))} for ${invoice.number}. This keeps your books right. It does not charge anyone.`}</Text>
            <Choices options={METHODS} value={method} onChange={setMethod} />
            <Problem text={problem} />
            <Button title="Mark as paid" busy={busy} onPress={() => void record()} />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

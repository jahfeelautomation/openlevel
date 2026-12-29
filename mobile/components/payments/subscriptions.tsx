import { useState } from 'react'
import { View } from 'react-native'
import { api } from '@/lib/api'
import { exact, priceText, subscriptionStatus, utcDay } from '@/lib/payments'
import { personName } from '@/lib/people'
import { at } from '@/lib/when'
import { popUp } from '../ask'
import { Day } from '../day'
import { icons } from '../icons'
import { Pick } from '../pick'
import { PickContact } from '../pick-contact'
import { Text } from '../text'
import { Button, Empty, Problem, Row, Screen, Sheet, useLoad } from '../ui'
import { useAct } from '../use-act'
import { names, Status, sure, type TabProps, Totals } from './parts'
import type { Product } from './products'

interface Subscription { id: string; name: string; amount_cents: number; billing_interval: string; status: string; contact_id: string | null; next_renewal: string | null }
interface Data { subscriptions: Subscription[]; summary: { active: number; paused: number; canceled: number; mrr_cents: number }; products: Product[]; people: Record<string, string> }
interface Draft { product: string; contact: { id: string; name: string } | null; start: string }

const shortDay = (iso: string) => at(utcDay(iso), '12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** Who pays you again and again. OpenLevel keeps the record; it does not charge anyone. */
export function Subscriptions({ loc, tabs }: TabProps) {
  const on = useLoad<Data>(async () => {
    const [subs, { products }, people] = await Promise.all([api.get(loc, 'subscriptions'), api.get(loc, 'products'), names(loc)])
    return { ...subs, products, people }
  }, [loc])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [picking, setPicking] = useState(false)
  const [open, setOpen] = useState<Subscription | null>(null)
  const { busy, problem, act, clear } = useAct()
  const data = on.data
  const sellable = (data?.products ?? []).filter((p) => p.type === 'recurring' && p.status === 'active')
  const run = async (what: string, work: () => Promise<unknown>) => {
    if (!(await act(() => sure(what, work())))) return
    setDraft(null)
    setOpen(null)
    await on.reload()
  }
  const turn = (status: string) => void run('the subscription was changed', () => api.change(loc, 'PATCH', `subscriptions/${open?.id}`, { status }))
  const cancel = () =>
    popUp('Cancel this subscription?', 'This only changes the record in OpenLevel. If a card is being charged somewhere else, stop it there too.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel it', style: 'destructive', onPress: () => turn('canceled') },
    ])
  const remove = () =>
    popUp('Delete this subscription?', 'The record is gone for good. It does not stop a card being charged somewhere else.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run('the subscription was deleted', () => api.change(loc, 'DELETE', `subscriptions/${open?.id}`)) },
    ])
  const start = () =>
    draft && void run('the subscription was created', () =>
      api.change(loc, 'POST', 'subscriptions', { productId: draft.product, ...(draft.contact ? { contactId: draft.contact.id } : {}), ...(draft.start ? { startedAt: draft.start } : {}) }))
  return (
    <Screen top title="Payments" on={on}>
      {tabs}
      {data && <Totals list={[['Every month', exact(data.summary.mrr_cents)], ['Active', data.summary.active], ['Paused', data.summary.paused], ['Canceled', data.summary.canceled]]} />}
      <Button title="New subscription" className="mb-4" onPress={() => { clear(); setDraft({ product: '', contact: null, start: '' }) }} />
      {data?.subscriptions.length === 0 && <Empty icon={icons.money} text="No subscriptions yet." />}
      {data?.subscriptions.map((s) => (
        <Row
          key={s.id}
          title={(s.contact_id && data.people[s.contact_id]) || 'No contact'}
          detail={[s.name, s.status === 'active' && s.next_renewal ? `renews ${shortDay(s.next_renewal)}` : null].filter(Boolean).join(', ')}
          dim={s.status === 'canceled'}
          right={<View className="items-end"><Text className="text-sm font-bold text-ink">{priceText(s.amount_cents, s.billing_interval)}</Text><Status text={subscriptionStatus(s.status)} /></View>}
          onPress={() => { clear(); setOpen(s) }}
        />
      ))}
      <Sheet open={!!draft && !picking} title="New subscription" onClose={() => setDraft(null)}>
        {draft && (
          <>
            {sellable.length === 0 && <Text className="mb-3 text-sm text-slate-600">Add a product that repeats first, on the Products tab.</Text>}
            <Pick label="Product" options={sellable.map((p) => ({ id: p.id, label: `${p.name}, ${priceText(p.price_cents, p.recurring_interval)}` }))} value={draft.product} onChange={(product) => setDraft({ ...draft, product })} />
            <Row title={draft.contact?.name ?? 'No contact'} detail="Who it is for. Tap to choose" onPress={() => setPicking(true)} />
            <Day label="Start date" none="Today" value={draft.start} onChange={(day) => setDraft({ ...draft, start: day })} />
            <Problem text={problem} />
            <Button title="Start it" busy={busy} disabled={!draft.product} onPress={start} />
          </>
        )}
      </Sheet>
      <PickContact open={picking} locationId={loc} onClose={() => setPicking(false)} onPick={(c) => { setDraft((d) => d && { ...d, contact: { id: c.id, name: personName(c) } }); setPicking(false) }} />
      <Sheet open={!!open} title={open?.name ?? ''} onClose={() => setOpen(null)}>
        <Problem text={problem} />
        {open?.status === 'active' && <Button title="Pause" tone="quiet" busy={busy} onPress={() => turn('paused')} />}
        {open && open.status !== 'active' && <Button title={open.status === 'paused' ? 'Resume' : 'Start again'} busy={busy} onPress={() => turn('active')} />}
        {open && open.status !== 'canceled' && <Button className="mt-2" title="Cancel subscription" tone="quiet" busy={busy} onPress={cancel} />}
        <Button className="mt-2" title="Delete" tone="danger" busy={busy} onPress={remove} />
      </Sheet>
    </Screen>
  )
}

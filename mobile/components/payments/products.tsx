import { useState } from 'react'
import { api } from '@/lib/api'
import { amountText, dollars } from '@/lib/deals'
import { INTERVALS, priceText } from '@/lib/payments'
import { popUp } from '../ask'
import { icons } from '../icons'
import { Text } from '../text'
import { Button, Choices, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '../ui'
import { useAct } from '../use-act'
import { Status, sure, type TabProps } from './parts'

export interface Product { id: string; name: string; description: string; price_cents: number; type: string; recurring_interval: string | null; status: string }
interface Draft { id: string | null; name: string; about: string; price: string; repeats: string; archived: boolean }

const REPEATS = [{ id: '', label: 'One time' }, ...INTERVALS]

/** What you sell, and for how much. */
export function Products({ loc, tabs }: TabProps) {
  const on = useLoad<Product[]>(async () => (await api.get(loc, 'products')).products, [loc])
  const [draft, setDraft] = useState<Draft | null>(null)
  const { busy, problem, act, clear } = useAct()
  const price = draft && dollars(draft.price)
  const open = (p?: Product) => {
    clear()
    setDraft({
      id: p?.id ?? null, name: p?.name ?? '', about: p?.description ?? '', price: p ? amountText(p.price_cents) || '0' : '',
      repeats: p?.type === 'recurring' ? (p.recurring_interval ?? 'month') : '', archived: p?.status === 'archived',
    })
  }
  const run = async (what: string, work: () => Promise<unknown>) => {
    if (!(await act(() => sure(what, work())))) return
    setDraft(null)
    await on.reload()
  }
  const save = () => {
    if (!draft || price === null) return
    const body = {
      name: draft.name.trim(), description: draft.about.trim(), priceCents: price,
      ...(draft.repeats ? { type: 'recurring', recurringInterval: draft.repeats } : { type: 'one_time' }),
    }
    void run('the product was saved', () => (draft.id ? api.change(loc, 'PATCH', `products/${draft.id}`, body) : api.change(loc, 'POST', 'products', body)))
  }
  const remove = (d: Draft) =>
    popUp(`Delete ${d.name}?`, 'It is gone for good. To keep it but stop selling it, archive it instead.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run('the product was deleted', () => api.change(loc, 'DELETE', `products/${d.id}`)) },
    ])
  return (
    <Screen top title="Payments" on={on}>
      {tabs}
      <Button title="New product" className="mb-4" onPress={() => open()} />
      {on.data?.length === 0 && <Empty icon={icons.money} text="No products yet. Add what you sell." />}
      {on.data?.map((p) => (
        <Row key={p.id} title={p.name} detail={p.description || null} dim={p.status === 'archived'} onPress={() => open(p)}
          right={p.status === 'archived' ? <Status text="Archived" /> : <Text className="text-sm font-bold text-ink">{priceText(p.price_cents, p.type === 'recurring' ? p.recurring_interval : null)}</Text>} />
      ))}
      <Sheet open={!!draft} title={draft?.id ? 'Edit product' : 'New product'} onClose={() => setDraft(null)}>
        {draft && (
          <>
            <Field label="Name" value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} placeholder="Property inspection" />
            <Field label="Price ($)" value={draft.price} onChangeText={(text) => setDraft({ ...draft, price: text })} keyboardType="decimal-pad" placeholder="0.00" />
            <Choices options={REPEATS} value={draft.repeats} onChange={(repeats) => setDraft({ ...draft, repeats })} />
            <Field label="Description (optional)" value={draft.about} onChangeText={(about) => setDraft({ ...draft, about })} multiline />
            <Problem text={problem ?? (price === null ? 'Check the price.' : null)} />
            <Button title="Save" busy={busy} disabled={!draft.name.trim() || !draft.price.trim() || price === null} onPress={save} />
            {!!draft.id && (
              <>
                <Button className="mt-2" title={draft.archived ? 'Bring it back' : 'Archive'} tone="quiet" busy={busy}
                  onPress={() => void run('the product was changed', () => api.change(loc, 'PATCH', `products/${draft.id}`, { status: draft.archived ? 'active' : 'archived' }))} />
                <Button className="mt-2" title="Delete" tone="danger" busy={busy} onPress={() => remove(draft)} />
              </>
            )}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

import { useState } from 'react'
import { api } from '@/lib/api'
import { amountText } from '@/lib/deals'
import { type Coupon, type CouponDraft, couponLabel, couponState, couponToSave, couponUsage } from '@/lib/payments'
import { dayId } from '@/lib/when'
import { popUp } from '../ask'
import { Day } from '../day'
import { icons } from '../icons'
import { Button, Choices, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '../ui'
import { useAct } from '../use-act'
import { Status, sure, type TabProps, Totals } from './parts'

interface Data { coupons: Coupon[]; summary: { active: number; redeemable: number; redemptions: number; archived: number } }
type Draft = CouponDraft & { id: string | null; archived: boolean }

const TYPES = [{ id: 'percent', label: 'Percent off' }, { id: 'fixed', label: 'Dollars off' }]

/** Discount codes. */
export function Coupons({ loc, tabs }: TabProps) {
  const on = useLoad<Data>(() => api.get(loc, 'coupons'), [loc])
  const [draft, setDraft] = useState<Draft | null>(null)
  const { busy, problem, act, clear } = useAct()
  const body = draft && couponToSave(draft)
  const set = (change: Partial<Draft>) => draft && setDraft({ ...draft, ...change })
  const open = (c?: Coupon) => {
    clear()
    setDraft({
      id: c?.id ?? null, archived: c?.status === 'archived', code: c?.code ?? '', type: c?.discount_type ?? 'percent',
      value: !c ? '' : c.discount_type === 'percent' ? String(c.discount_value) : amountText(c.discount_value),
      limit: c?.max_redemptions ? String(c.max_redemptions) : '', about: c?.description ?? '', until: c?.expires_at ? dayId(new Date(c.expires_at)) : '',
    })
  }
  const run = async (what: string, work: () => Promise<unknown>) => {
    if (!(await act(() => sure(what, work())))) return
    setDraft(null)
    await on.reload()
  }
  const remove = (d: Draft) =>
    popUp(`Delete ${d.code}?`, 'It is gone for good, with its count of uses. To keep the history, archive it instead.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run('the coupon was deleted', () => api.change(loc, 'DELETE', `coupons/${d.id}`)) },
    ])
  const sum = on.data?.summary
  return (
    <Screen top title="Payments" on={on}>
      {tabs}
      {sum && <Totals list={[['Usable now', sum.redeemable], ['Times used', sum.redemptions], ['Active', sum.active], ['Archived', sum.archived]]} />}
      <Button title="New coupon" className="mb-4" onPress={() => open()} />
      {on.data?.coupons.length === 0 && <Empty icon={icons.money} text="No coupons yet." />}
      {on.data?.coupons.map((c) => (
        <Row key={c.id} title={c.code} detail={[couponLabel(c), couponUsage(c), c.description].filter(Boolean).join(', ')} dim={c.status === 'archived'} right={<Status text={couponState(c)} />} onPress={() => open(c)} />
      ))}
      <Sheet open={!!draft} title={draft?.id ? 'Edit coupon' : 'New coupon'} onClose={() => setDraft(null)}>
        {draft && (
          <>
            <Field label="Code" value={draft.code} onChangeText={(code) => set({ code })} autoCapitalize="characters" autoCorrect={false} placeholder="SUMMER25" />
            <Choices options={TYPES} value={draft.type} onChange={(type) => set({ type, value: '' })} />
            <Field label={draft.type === 'percent' ? 'Percent off' : 'Dollars off'} value={draft.value} onChangeText={(value) => set({ value })} keyboardType="decimal-pad" placeholder={draft.type === 'percent' ? '25' : '50.00'} />
            <Field label="How many times it can be used (optional)" value={draft.limit} onChangeText={(limit) => set({ limit })} keyboardType="number-pad" placeholder="No limit" />
            <Day label="Last day it works" none="It never ends" value={draft.until} onChange={(until) => set({ until })} />
            <Field label="Note (optional)" value={draft.about} onChangeText={(about) => set({ about })} placeholder="Summer sale" />
            <Problem text={problem ?? (draft.code && draft.value && typeof body === 'string' ? body : null)} />
            <Button title="Save" busy={busy} disabled={typeof body === 'string'}
              onPress={() => void run('the coupon was saved', () => (draft.id ? api.change(loc, 'PATCH', `coupons/${draft.id}`, body) : api.change(loc, 'POST', 'coupons', body)))} />
            {!!draft.id && (
              <>
                <Button className="mt-2" title={draft.archived ? 'Bring it back' : 'Archive'} tone="quiet" busy={busy}
                  onPress={() => void run('the coupon was changed', () => api.change(loc, 'PATCH', `coupons/${draft.id}`, { status: draft.archived ? 'active' : 'archived' }))} />
                <Button className="mt-2" title="Delete" tone="danger" busy={busy} onPress={() => remove(draft)} />
              </>
            )}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

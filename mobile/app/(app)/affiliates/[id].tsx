import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Switch, View } from 'react-native'
import { popUp } from '@/components/ask'
import type { Contact } from '@/components/contact-form'
import { PickContact } from '@/components/pick-contact'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Card, Choices, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api, BASE_URL } from '@/lib/api'
import { COLORS } from '@/lib/colors'
import { dollars } from '@/lib/deals'
import { money, sinceText } from '@/lib/format'
import { personName } from '@/lib/people'
import { commission, type Program } from '@/lib/selling'

interface Affiliate { id: string; name: string; email: string | null; code: string; status: string; ref_url: string }
interface Sale { id: string; description: string | null; contact_name: string | null; amount_cents: number | string; commission_cents: number | string; status: string; occurred_at: string }
interface Click { id: string; clicked_at: string; contact_name: string | null }
interface Summary { clicks: number; referrals: number; conversionRate: number; salesVolumeCents: number; commissionCents: number; pendingCents: number; paidCents: number; owedCents: number }

const STATUSES = [{ id: 'pending', label: 'Pending' }, { id: 'approved', label: 'Approved' }, { id: 'paid', label: 'Paid' }]

/** One affiliate: their link, the sales they sent and what is owed (AffiliateDetail.tsx). */
export default function AffiliateScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `affiliates/${id}`
  const on = useLoad(async () => {
    const [detail, all] = await Promise.all([api.get(loc, path), api.get(loc, 'affiliates')])
    return { ...(detail as { affiliate: Affiliate; referrals: Sale[]; clicks: Click[]; summary: Summary }), program: all.program as Program | null }
  }, [loc, path])
  const [sale, setSale] = useState<{ amount: string; description: string; who: Contact | null } | null>(null)
  const [picking, setPicking] = useState(false)
  const [edit, setEdit] = useState<{ name: string; email: string; code: string; active: boolean } | null>(null)
  const { busy, problem, act, clear } = useAct()
  const data = on.data
  const cents = sale ? dollars(sale.amount) : null
  const change = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setSale(null)
    setEdit(null)
    await on.reload()
  }
  const askToPay = (owed: number, name: string) =>
    popUp(`Mark ${money(owed)} as paid?`, `This only keeps your records straight. It does not send ${name} any money.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Mark as paid', onPress: () => void change(() => api.change(loc, 'POST', `${path}/payout`)) },
    ])
  const remove = (name: string) =>
    popUp(`Delete ${name}?`, 'Their link stops working, and their clicks and sales history are gone for good.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void act(() => api.change(loc, 'DELETE', path)).then((ok) => ok && router.back()) },
    ])

  return (
    <Screen title={data?.affiliate.name ?? 'Affiliate'} on={on}>
      {data && (
        <>
          <Card>
            <Text className="mb-1 text-xs font-bold text-slate-500">{data.affiliate.status === 'active' ? 'Their link' : 'Their link (paused)'}</Text>
            <ShareLink url={new URL(data.affiliate.ref_url, BASE_URL).href} canOpen={false} />
            <Text className="text-xs text-slate-500">
              {data.summary.clicks} clicks, {data.summary.referrals} sales worth {money(data.summary.salesVolumeCents)}. {data.summary.conversionRate} sales for every 100 clicks.
            </Text>
          </Card>
          <Card>
            <Text className="text-xs font-bold text-slate-500">You owe</Text>
            <Text className="text-2xl font-bold text-ink">{money(data.summary.owedCents)}</Text>
            <Text className="mb-3 mt-1 text-xs text-slate-500">{money(data.summary.pendingCents)} waiting for your approval, {money(data.summary.paidCents)} already paid.</Text>
            {data.summary.owedCents > 0 && <Button title="Mark as paid" tone="quiet" busy={busy} onPress={() => askToPay(data.summary.owedCents, data.affiliate.name)} />}
          </Card>
          {!sale && !edit && <Problem text={problem} />}
          <Heading>Sales they sent</Heading>
          <Button title="Record a sale" className="mb-3" disabled={!data.program} onPress={() => { clear(); setSale({ amount: '', description: '', who: null }) }} />
          {!data.referrals.length && <Text className="mb-3 text-sm text-slate-500">None recorded yet.</Text>}
          {data.referrals.map((s) => (
            <Card key={s.id}>
              <View className="mb-2 flex-row">
                <View className="flex-1 pr-3">
                  <Text className="text-sm font-bold text-ink">{s.description || s.contact_name || 'Sale'}</Text>
                  <Text className="text-xs text-slate-500">{sinceText(s.occurred_at)}</Text>
                </View>
                <View className="items-end">
                  <Text className="text-sm font-bold text-ink">{money(s.amount_cents)}</Text>
                  <Text className="text-xs text-slate-500">{money(s.commission_cents)} for them</Text>
                </View>
              </View>
              <Choices options={STATUSES} value={s.status} onChange={(status) => { if (status !== s.status) void change(() => api.change(loc, 'PATCH', `${path}/referrals/${s.id}`, { status })) }} />
            </Card>
          ))}
          <Heading>Recent clicks</Heading>
          {!data.clicks.length && <Text className="mb-3 text-sm text-slate-500">Nobody has opened the link yet.</Text>}
          {data.clicks.slice(0, 5).map((c) => <Row key={c.id} title={c.contact_name ?? 'Someone not in your contacts'} detail={sinceText(c.clicked_at)} />)}
          <Button
            className="mt-4"
            title="Edit affiliate"
            tone="quiet"
            onPress={() => { clear(); setEdit({ name: data.affiliate.name, email: data.affiliate.email ?? '', code: data.affiliate.code, active: data.affiliate.status === 'active' }) }}
          />
          <Button className="mt-2" title="Delete affiliate" tone="quiet" disabled={busy} onPress={() => remove(data.affiliate.name)} />
        </>
      )}

      <Sheet open={!!sale && !picking} title="Record a sale" onClose={() => setSale(null)}>
        {sale && data?.program && (
          <>
            <Field label="Sale amount ($)" value={sale.amount} onChangeText={(amount) => setSale({ ...sale, amount })} keyboardType="decimal-pad" />
            {!!cents && <Text className="mb-3 text-sm text-slate-600">They earn {money(commission(data.program, cents))}.</Text>}
            <Field label="What it was (optional)" value={sale.description} onChangeText={(description) => setSale({ ...sale, description })} />
            <Row title={sale.who ? personName(sale.who) : 'Choose the customer'} detail={sale.who ? 'Tap to change' : 'You can leave this empty'} onPress={() => setPicking(true)} />
            <Problem text={problem} />
            <Button
              title="Record sale"
              busy={busy}
              disabled={!cents}
              onPress={() => void change(() => api.change(loc, 'POST', `${path}/referrals`, { amountCents: cents, description: sale.description.trim() || null, contactId: sale.who?.id ?? null }))}
            />
          </>
        )}
      </Sheet>
      <PickContact open={picking} title="Who bought?" locationId={loc} onClose={() => setPicking(false)} onPick={(who) => { setSale((s) => s && { ...s, who }); setPicking(false) }} />
      <Sheet open={!!edit} title="Edit affiliate" onClose={() => setEdit(null)}>
        {edit && (
          <>
            <Field label="Name" value={edit.name} onChangeText={(name) => setEdit({ ...edit, name })} />
            <Field label="Email" value={edit.email} onChangeText={(email) => setEdit({ ...edit, email })} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            <Field label="Referral code" value={edit.code} onChangeText={(code) => setEdit({ ...edit, code })} autoCapitalize="characters" autoCorrect={false} />
            <Text className="mb-3 text-xs text-slate-500">The code is part of their link. Changing it stops the old link.</Text>
            <View className="mb-4 flex-row items-center">
              <Switch accessibilityLabel="Active" value={edit.active} trackColor={{ true: COLORS.brand[600] }} onValueChange={(active) => setEdit({ ...edit, active })} />
              <Text className="ml-2 text-sm text-slate-600">Active</Text>
            </View>
            <Problem text={problem} />
            <Button
              title="Save changes"
              busy={busy}
              disabled={!edit.name.trim() || !edit.code.trim()}
              onPress={() => void change(() => api.change(loc, 'PATCH', path, { name: edit.name.trim(), email: edit.email.trim() || null, code: edit.code.trim(), status: edit.active ? 'active' : 'paused' }))}
            />
          </>
        )}
      </Sheet>
    </Screen>
  )
}

import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Switch, View } from 'react-native'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Card, Choices, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { COLORS } from '@/lib/colors'
import { amountText } from '@/lib/deals'
import { money } from '@/lib/format'
import { prettyUrl } from '@/lib/sections'
import { type Program as Rate, rate, rateLabel } from '@/lib/selling'

interface Program extends Rate { id: string; name: string; status: string; landing_url: string }
interface Affiliate { id: string; name: string; status: string; clicks: number; referrals: number; commission_approved_cents: number | string }
interface Rollup { affiliates: number; clicks: number; referrals: number; salesVolumeCents: number; commissionCents: number; owedCents: number }
interface ProgramDraft { id: string | null; name: string; type: string; value: string; landing: string; active: boolean }

const TYPES = [{ id: 'percent', label: 'Percent of sale' }, { id: 'flat', label: 'Flat amount' }]
const isLink = (text: string) => /^https?:\/\/\S+$/i.test(text.trim())

/** People who send you business, and what you owe them (src/features/affiliates/AffiliatesPage.tsx). */
export default function AffiliatesScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<{ program: Program | null; affiliates: Affiliate[]; rollup: Rollup }>(() => api.get(loc, 'affiliates'), [loc])
  const [program, setProgram] = useState<ProgramDraft | null>(null)
  const [person, setPerson] = useState<{ name: string; email: string; code: string } | null>(null)
  const { busy, problem, act, clear } = useAct()
  const data = on.data
  const now = data?.program
  const value = program && rate(program.type, program.value)

  const editProgram = () => {
    clear()
    setProgram({
      id: now?.id ?? null,
      name: now?.name ?? '',
      type: now?.commission_type ?? 'percent',
      value: !now ? '' : now.commission_type === 'flat' ? amountText(Number(now.commission_value)) || '0' : String(Number(now.commission_value)),
      landing: now?.landing_url ?? '',
      active: now ? now.status === 'active' : true,
    })
  }
  const saveProgram = async () => {
    if (!program || value === null) return
    const body = { name: program.name.trim(), commissionType: program.type, commissionValue: value, landingUrl: program.landing.trim(), status: program.active ? 'active' : 'paused' }
    const ok = await act(() => (program.id ? api.change(loc, 'PATCH', `affiliates/program/${program.id}`, body) : api.change(loc, 'POST', 'affiliates/program', body)))
    if (!ok) return
    setProgram(null)
    await on.reload()
  }
  const addPerson = () =>
    act(async () => {
      if (!person) return
      const body = { name: person.name.trim(), email: person.email.trim() || null, ...(person.code.trim() ? { code: person.code.trim() } : {}) }
      const { affiliate } = await api.change(loc, 'POST', 'affiliates', body)
      setPerson(null)
      void on.reload()
      router.push(`/affiliates/${affiliate.id}`)
    })

  return (
    <Screen top title="Affiliates" on={on}>
      {data && !now && (
        <>
          <Empty icon={icons.people} text="Set up your referral program. Pick what a sale earns, and where referral links send people." />
          <Button title="Set up the program" onPress={editProgram} />
        </>
      )}
      {data && now && (
        <>
          <Card>
            <Text className="text-base font-bold text-ink">{now.name}</Text>
            <Text className="mb-3 text-xs text-slate-500">{rateLabel(now)} · {prettyUrl(now.landing_url)} · {now.status === 'active' ? 'Active' : 'Paused'}</Text>
            <Button title="Edit program" tone="quiet" onPress={editProgram} />
          </Card>
          <Card>
            <Text className="text-xs font-bold text-slate-500">You owe</Text>
            <Text className="text-2xl font-bold text-ink">{money(data.rollup.owedCents)}</Text>
            <Text className="mt-1 text-xs text-slate-500">
              {data.rollup.clicks} clicks, {data.rollup.referrals} sales worth {money(data.rollup.salesVolumeCents)}, {money(data.rollup.commissionCents)} earned in all.
            </Text>
          </Card>
          <Button title="Add an affiliate" className="mb-4" onPress={() => { clear(); setPerson({ name: '', email: '', code: '' }) }} />
          {!data.affiliates.length && <Empty icon={icons.people} text="No affiliates yet. Add one and they get their own link right away." />}
          {data.affiliates.map((a) => (
            <Row
              key={a.id}
              title={a.name}
              detail={[a.status !== 'active' && 'Paused', `${a.clicks} clicks`, `${a.referrals} sales`].filter(Boolean).join(' · ')}
              right={<Text className="text-sm text-slate-600">{money(a.commission_approved_cents)} owed</Text>}
              onPress={() => router.push(`/affiliates/${a.id}`)}
            />
          ))}
        </>
      )}

      <Sheet open={!!program} title={program?.id ? 'Edit program' : 'Set up the program'} onClose={() => setProgram(null)}>
        {program && (
          <>
            <Field label="Program name" value={program.name} onChangeText={(name) => setProgram({ ...program, name })} />
            <Choices options={TYPES} value={program.type} onChange={(type) => setProgram({ ...program, type, value: '' })} />
            <Field label={program.type === 'flat' ? 'Amount for each sale ($)' : 'Percent of each sale'} value={program.value} onChangeText={(text) => setProgram({ ...program, value: text })} keyboardType="decimal-pad" />
            {program.type === 'percent' && (value ?? 0) > 100 && <Text className="mb-3 text-xs text-amber-700">Over 100% pays out more than the sale itself.</Text>}
            <Field label="Page their links open" value={program.landing} onChangeText={(landing) => setProgram({ ...program, landing })} placeholder="https://" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
            <View className="mb-4 flex-row items-center">
              <Switch accessibilityLabel="Program is active" value={program.active} trackColor={{ true: COLORS.brand[600] }} onValueChange={(active) => setProgram({ ...program, active })} />
              <Text className="ml-2 text-sm text-slate-600">Program is active</Text>
            </View>
            {!!program.id && <Text className="mb-3 text-xs text-slate-500">A new rate counts for sales you record from now on.</Text>}
            <Problem text={problem} />
            <Button title="Save program" busy={busy} disabled={!program.name.trim() || value === null || !isLink(program.landing)} onPress={() => void saveProgram()} />
          </>
        )}
      </Sheet>
      <Sheet open={!!person} title="Add an affiliate" onClose={() => setPerson(null)}>
        {person && (
          <>
            <Field label="Name" value={person.name} onChangeText={(name) => setPerson({ ...person, name })} />
            <Field label="Email (optional)" value={person.email} onChangeText={(email) => setPerson({ ...person, email })} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            <Field label="Referral code (optional)" value={person.code} onChangeText={(code) => setPerson({ ...person, code })} autoCapitalize="characters" autoCorrect={false} placeholder="Made from their name" />
            <Problem text={problem} />
            <Button title="Add them" busy={busy} disabled={!person.name.trim()} onPress={() => void addPerson()} />
          </>
        )}
      </Sheet>
    </Screen>
  )
}

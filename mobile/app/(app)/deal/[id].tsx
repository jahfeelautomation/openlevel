import { useState } from 'react'
import { View } from 'react-native'
import { Text } from '@/components/text'
import { useLocalSearchParams, useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'

import { DealFields } from '@/components/deal-fields'
import { icons } from '@/components/icons'
import type { Member } from '@/components/tasks'
import { Button, Card, Choices, errorText, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useSeen } from '@/components/use-seen'
import { api } from '@/lib/api'
import { amountText, dealEdits, dollars, quietText, type Deal, type DealForm, type Pipeline } from '@/lib/deals'
import { money } from '@/lib/format'
import { useSession } from '@/app/ctx'

const STATUS: Record<string, string> = { open: 'Open', won: 'Won', lost: 'Lost', abandoned: 'Dropped' }

export default function DealScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()
  const on = useLoad<{ deal: Deal; pipelines: Pipeline[]; team: Member[]; reasons: string[] }>(async () => {
    const [deal, pipelines, team, lost] = await Promise.all([
      api.get(loc, `/opportunities/${id}`),
      api.getPipelines(loc),
      api.get(loc, '/team'),
      api.get(loc, '/opportunities/lost-reasons'),
    ])
    return { deal: deal.opportunity, pipelines: pipelines.pipelines, team: team.team, reasons: lost.reasons.map((one: { reason: string }) => one.reason) }
  }, [loc, id])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<DealForm | null>(null)
  const [contactName, setContactName] = useState<string | null>(null)
  const [losing, setLosing] = useState(false)
  const [reason, setReason] = useState('')

  const deal = on.data?.deal
  useSeen('deal', loc, deal?.id)
  const stages = on.data?.pipelines.find((one) => one.id === deal?.pipeline_id)?.stages ?? []
  const owner = on.data?.team.find((one) => one.id === deal?.assignee)?.name

  /** True when it was saved, so a sheet knows whether to close. */
  const change = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await api.change(loc, 'PATCH', `/opportunities/${id}`, body)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      await on.reload()
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const edit = () => {
    if (!deal) return
    setError(null)
    setContactName(deal.contact_name)
    setForm({ name: deal.name, amount: amountText(Number(deal.value_cents)), assignee: deal.assignee ?? '', contactId: deal.contact_id })
  }
  const save = async () => {
    if (!deal || !form) return
    const edits = dealEdits(deal, form)
    if (!Object.keys(edits).length || (await change(edits))) setForm(null)
  }

  return (
    <Screen title={deal?.name ?? 'Deal'} on={on}>
      {error && !form && !losing && <Problem text={error} />}
      {deal && (
        <>
          <Card>
            <Text className="text-ink text-3xl font-bold">{money(Number(deal.value_cents))}</Text>
            <Text className={`mt-1 text-base ${deal.status === 'open' ? 'text-brand-500' : deal.status === 'won' ? 'text-emerald-700' : 'text-slate-500'}`}>
              {STATUS[deal.status] ?? deal.status}
              {deal.lost_reason ? `: ${deal.lost_reason}` : ''}
            </Text>
            {deal.status === 'open' && !!deal.quiet_since && <Text className="mt-1 text-sm font-bold text-amber-700">{quietText(deal.quiet_since, new Date())}</Text>}
          </Card>
          <Row
            icon={icons.person}
            title={deal.contact_name ?? 'No customer yet'}
            onPress={deal.contact_id ? () => router.push(`/contact/${deal.contact_id}`) : edit}
          />
          <Row icon={icons.people} title={owner ?? 'Nobody owns this yet'} detail={deal.source ? `Came from ${deal.source}` : undefined} />

          {deal.status === 'open' ? (
            <>
              <Heading>Stage</Heading>
              <Choices
                options={stages.map((stage) => ({ id: stage.id, label: stage.name }))}
                value={deal.stage_id}
                onChange={(stageId) => { if (!busy && stageId !== deal.stage_id) change({ stageId }) }}
              />
              <View className="mt-6 gap-3">
                <Button title="Won" busy={busy} onPress={() => change({ status: 'won' })} />
                <Button title="Lost" tone="quiet" disabled={busy} onPress={() => { setError(null); setReason(''); setLosing(true) }} />
              </View>
            </>
          ) : (
            <View className="mt-6">
              <Button title="Open it again" tone="quiet" busy={busy} onPress={() => change({ status: 'open' })} />
            </View>
          )}
          <View className="mt-3">
            <Button title="Edit" tone="quiet" disabled={busy} onPress={edit} />
          </View>
        </>
      )}

      <Sheet open={!!form} title="Edit deal" onClose={() => setForm(null)}>
        {error && <Problem text={error} />}
        {form && (
          <DealFields
            form={form}
            contactName={contactName}
            locationId={loc}
            team={on.data?.team ?? []}
            onChange={({ contactName: name, ...next }) => {
              if (name !== undefined) setContactName(name)
              setForm((now) => now && { ...now, ...next })
            }}
          />
        )}
        <Button title="Save" busy={busy} disabled={!form?.name.trim() || dollars(form.amount) === null} onPress={save} />
      </Sheet>

      <Sheet open={losing} title="Why was it lost?" onClose={() => setLosing(false)}>
        {error && <Problem text={error} />}
        {!!on.data?.reasons.length && (
          <Choices options={on.data.reasons.slice(0, 6).map((one) => ({ id: one, label: one }))} value={reason} onChange={setReason} />
        )}
        <Field label="Reason (optional)" value={reason} onChangeText={setReason} placeholder="Went with someone cheaper" maxLength={300} />
        <Button
          title="Mark lost"
          tone="danger"
          busy={busy}
          onPress={async () => { if (await change({ status: 'lost', ...(reason.trim() ? { lostReason: reason.trim() } : {}) })) setLosing(false) }}
        />
      </Sheet>
    </Screen>
  )
}

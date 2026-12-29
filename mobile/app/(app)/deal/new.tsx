import * as Haptics from 'expo-haptics'
import { useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'

import { DealFields } from '@/components/deal-fields'
import type { Member } from '@/components/tasks'
import { Button, Choices, Empty, errorText, Heading, Problem, Screen, useLoad } from '@/components/ui'
import { icons } from '@/components/icons'
import { api } from '@/lib/api'
import { dollars, startPipeline, type DealForm, type Pipeline } from '@/lib/deals'
import { personName } from '@/lib/people'
import { useKeepChanges } from '@/components/use-keep-changes'
import { useSession } from '@/app/ctx'

export default function NewDealScreen() {
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()
  const asked = useLocalSearchParams<{ contactId?: string; pipelineId?: string; stageId?: string }>()

  const [form, setForm] = useState<DealForm>({ name: '', amount: '', assignee: operator?.id ?? '', contactId: asked.contactId ?? null })
  const [contactName, setContactName] = useState<string | null>(null)
  const [pipelineId, setPipelineId] = useState<string | null>(asked.pipelineId ?? null)
  const [stageId, setStageId] = useState<string | null>(asked.stageId ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const on = useLoad<{ pipelines: Pipeline[]; team: Member[] }>(async () => {
    const [pipelines, team, contact] = await Promise.all([
      api.getPipelines(loc),
      api.get(loc, '/team'),
      asked.contactId ? api.getContact(loc, asked.contactId) : null,
    ])
    if (contact) setContactName((now) => now ?? personName(contact.contact))
    return { pipelines: pipelines.pipelines, team: team.team }
  }, [loc, asked.contactId])

  const pipelines = on.data?.pipelines ?? []
  const pipeline = startPipeline(pipelines, pipelineId)
  const stage = pipeline?.stages.find((one) => one.id === stageId) ?? pipeline?.stages[0]
  const cents = dollars(form.amount)
  // Saving keeps the button busy until the new deal opens, so that move is never questioned.
  useKeepChanges(!busy && !!(form.name.trim() || form.amount.trim()))

  const save = async () => {
    if (!pipeline || !stage || cents === null) return
    setBusy(true)
    setError(null)
    try {
      const { opportunity } = await api.change(loc, 'POST', '/opportunities', {
        pipelineId: pipeline.id,
        stageId: stage.id,
        name: form.name.trim(),
        valueCents: cents,
        ...(form.contactId ? { contactId: form.contactId } : {}),
        ...(form.assignee ? { assignee: form.assignee } : {}),
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      router.replace(`/deal/${opportunity.id}`)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Screen
      title="New deal"
      on={on}
      footer={stage && <Button title="Save deal" busy={busy} disabled={!form.name.trim() || cents === null} onPress={save} />}
    >
      {on.data && !stage ? (
        <Empty icon={icons.deal} text="Set up a pipeline with stages on the website first." />
      ) : (
        <>
          {error && <Problem text={error} />}
          <DealFields
            form={form}
            contactName={contactName}
            locationId={loc}
            team={on.data?.team ?? []}
            onChange={({ contactName: name, ...next }) => {
              if (name !== undefined) setContactName(name)
              setForm((now) => ({ ...now, ...next }))
            }}
          />
          {pipelines.length > 1 && (
            <>
              <Heading>Pipeline</Heading>
              <Choices options={pipelines.map((one) => ({ id: one.id, label: one.name }))} value={pipeline?.id ?? ''} onChange={setPipelineId} />
            </>
          )}
          <Heading>Stage</Heading>
          <Choices options={(pipeline?.stages ?? []).map((one) => ({ id: one.id, label: one.name }))} value={stage?.id ?? ''} onChange={setStageId} />
        </>
      )}
    </Screen>
  )
}

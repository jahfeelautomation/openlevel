import { useRouter } from 'expo-router'
import { useState } from 'react'
import { icons } from '@/components/icons'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { DEAL_STATUSES, triggerBlock, triggerConfig, TRIGGERS, triggerText, type Workflow } from '@/lib/automations'
import { type Pipeline, stageOptions } from '@/lib/deals'

/** Every automation, what starts it, and whether it is on (src/features/automations/AutomationsPage.tsx). */
export default function AutomationsScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad(async () => {
    const [{ workflows }, { pipelines }, sending] = await Promise.all([
      api.get(loc, 'workflows'),
      api.get(loc, 'opportunities/pipelines'),
      api.get(loc, 'settings/automation-sending'),
    ])
    return { workflows: workflows as Workflow[], stages: stageOptions(pipelines as Pipeline[]), sending: sending.on as boolean }
  }, [loc])
  const [name, setName] = useState<string | null>(null)
  const [trigger, setTrigger] = useState('contact_created')
  const [value, setValue] = useState('')
  const { busy, problem, act, clear } = useAct()
  const block = name?.trim() ? triggerBlock(trigger, value) : 'Give it a name.'
  const stages = on.data?.stages ?? []

  const create = () =>
    act(async () => {
      const { workflow } = await api.change(loc, 'POST', 'workflows', { name: name?.trim(), triggerType: trigger, triggerConfig: triggerConfig(trigger, value) })
      setName(null)
      void on.reload()
      router.push(`/automations/${workflow.id}`)
    })

  return (
    <Screen top title="Automations" on={on}>
      <Button title="New automation" className="mb-4" onPress={() => { clear(); setTrigger('contact_created'); setValue(''); setName('') }} />
      {on.data && (
        <Text className="mb-4 text-xs text-slate-500">
          {on.data.sending
            ? 'Sending is on: texts and emails in live automations really go out.'
            : 'Sending is off: texts and emails are written on the timeline but not sent. An owner can turn it on in Settings, Sending.'}
        </Text>
      )}
      {on.data?.workflows.length === 0 && <Empty icon={icons.next} text="No automations yet. Make one to follow up without having to remember." />}
      {on.data?.workflows.map((w) => (
        <Row
          key={w.id}
          title={w.name}
          detail={triggerText(w, Object.fromEntries(stages.map((s) => [s.id, s.label])))}
          right={<Text className={`text-xs font-bold ${w.status === 'live' ? 'text-emerald-700' : 'text-slate-500'}`}>{w.status === 'live' ? 'Live' : 'Draft'}</Text>}
          onPress={() => router.push(`/automations/${w.id}`)}
        />
      ))}
      <Sheet open={name !== null} title="New automation" onClose={() => setName(null)}>
        <Field label="Name" value={name ?? ''} onChangeText={setName} placeholder="New lead welcome" />
        <Pick label="What starts it" options={TRIGGERS} value={trigger} onChange={(id) => { setTrigger(id); setValue('') }} />
        {trigger === 'tag_added' && <Field label="Tag" value={value} onChangeText={setValue} placeholder="seller" autoCapitalize="none" />}
        {trigger === 'deal_stage_changed' && <Pick label="Stage" options={stages} value={value} onChange={setValue} empty="Pick a stage" />}
        {trigger === 'deal_status_changed' && <Pick label="Status" options={DEAL_STATUSES} value={value} onChange={setValue} empty="Pick a status" />}
        <Problem text={problem} />
        <Button title="Create draft" busy={busy} disabled={!!block} onPress={() => void create()} />
        {!!block && <Text className="mt-2 text-xs text-slate-500">{block}</Text>}
      </Sheet>
    </Screen>
  )
}

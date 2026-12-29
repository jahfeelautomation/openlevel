import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { api } from '@/lib/api'
import { type ActiveRun, actionLabel, automationsLine, canJoin, inItLine, type Plan, type Workflow } from '@/lib/automations'
import { dayLabel, timeLabel } from '@/lib/format'
import { popUp } from './ask'
import { icons } from './icons'
import { Text } from './text'
import { Button, Card, Empty, errorText, GREEN, Heading, Problem, Row, Sheet, useLoad } from './ui'
import { useAct } from './use-act'

const OUTCOME = { run: 'Would run', wait: 'Wait', skip: 'Would skip' }
const when = (iso: string) => `${dayLabel(iso)}, ${timeLabel(iso)}`

/** What each step would do for one person. Nothing has happened yet. */
export const PlanSteps = ({ plan }: { plan: Plan }) => (
  <>
    {plan.steps.map((s) => (
      <Card key={s.position}>
        <Text className="text-xs font-bold text-slate-500">{OUTCOME[s.outcome]}</Text>
        <Text className="text-base font-bold text-ink">{`${s.position + 1}. ${actionLabel(s.type)}`}</Text>
        <Text className="text-sm text-slate-600">{s.detail}</Text>
        {!!s.message && <Text className="mt-2 text-sm text-ink">{[s.message.subject, s.message.body].filter(Boolean).join('\n\n')}</Text>}
      </Card>
    ))}
  </>
)

/** One person in an automation, or one automation a person is in, with a way out. Asks before it stops. */
export function InItCard({ run, title, locationId, onOpen, onChanged }: {
  run: ActiveRun
  title: string
  locationId: string
  onOpen?: () => void
  onChanged: () => void
}) {
  const { busy, problem, act } = useAct()
  const stop = async () => {
    await act(() => api.change(locationId, 'POST', `workflows/${run.workflow_id}/runs/${run.id}/stop`))
    onChanged()
  }
  return (
    <Card>
      <Text className="text-base font-bold text-ink">{title}</Text>
      <Text className="text-sm text-slate-600">{inItLine(run, when)}</Text>
      <Problem text={problem} />
      <View className="mt-3 flex-row gap-2">
        {onOpen && <Button title="Open contact" tone="quiet" className="flex-1" onPress={onOpen} />}
        <Button
          title="Stop"
          tone="quiet"
          className="flex-1"
          busy={busy}
          onPress={() =>
            popUp('Stop it for this person?', 'No more steps happen. What it already did stays done.', [
              { text: 'Keep going', style: 'cancel' },
              { text: 'Stop', style: 'destructive', onPress: () => void stop() },
            ])
          }
        />
      </View>
    </Card>
  )
}

/** Shows what an automation would do for someone, then puts them in it. The server lets nobody in twice. */
export function AddToAutomation({ who, name, workflow, locationId, onClose, onAdded }: {
  who: string | null
  name: string
  workflow: { id: string; name: string } | null
  locationId: string
  onClose: () => void
  onAdded: () => void
}) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const id = workflow?.id
  useEffect(() => {
    if (!who || !id) return
    let current = true
    setPlan(null)
    setFailed(null)
    clear()
    api.change(locationId, 'POST', `workflows/${id}/preview`, { contactId: who }).then(
      (next) => current && setPlan(next),
      (e) => current && setFailed(errorText(e)),
    )
    return () => { current = false }
  }, [who, id, locationId])
  const add = async () => {
    if (await act(() => api.change(locationId, 'POST', `workflows/${id}/people`, { contactId: who }))) onAdded()
  }
  return (
    <Sheet open={!!who && !!workflow} title={`Add ${name} to "${workflow?.name ?? ''}"`} onClose={() => { if (!busy) onClose() }}>
      <Text className="mb-3 text-sm text-slate-600">This is what it would do. Nothing happens until you press Add.</Text>
      <Problem text={failed} />
      {!plan && !failed && <ActivityIndicator color={GREEN} />}
      {plan && (
        <>
          <PlanSteps plan={plan} />
          <Text className="mb-3 text-xs text-slate-500">
            {'It starts at step 1 right away. '}
            {plan.sending
              ? 'Its texts and emails really go to this person.'
              : 'Automation sending is off, so its texts and emails are written on the timeline, not sent.'}
          </Text>
          <Problem text={problem} />
          <Button title="Add" busy={busy} onPress={() => void add()} />
        </>
      )}
    </Sheet>
  )
}

/** The automations a contact is in, on their own page (src/features/contacts/ContactAutomations.tsx). */
export function ContactAutomations({ locationId, contactId, first, archived, onChanged }: {
  locationId: string
  contactId: string
  first: string
  archived: boolean
  onChanged: () => void
}) {
  const on = useLoad(async () => {
    const [{ automations }, { workflows }] = await Promise.all([
      api.get(locationId, `/contacts/${contactId}/automations`), api.get(locationId, 'workflows'),
    ])
    return { inIt: automations as ActiveRun[], all: workflows as Workflow[] }
  }, [locationId, contactId])
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState<Workflow | null>(null)
  const inIt = on.data?.inIt ?? []
  const free = archived ? [] : canJoin(on.data?.all ?? [], inIt)
  const changed = () => {
    void on.reload()
    onChanged()
  }
  return (
    <>
      <Row
        title={on.data ? automationsLine(inIt) : on.error ? 'Could not load their automations' : 'Automations'}
        detail={on.data ? 'See, stop or add' : undefined}
        icon={icons.automation}
        onPress={() => (on.data ? setOpen(true) : void on.reload())}
      />
      <Sheet open={open && !adding} title={`${first}'s automations`} onClose={() => setOpen(false)}>
        {inIt.length === 0 && <Empty text="Not in any right now." />}
        {inIt.map((run) => <InItCard key={run.id} run={run} title={run.workflow_name} locationId={locationId} onChanged={changed} />)}
        {free.length > 0 && <Heading>Add to an automation</Heading>}
        {free.map((w) => <Row key={w.id} title={w.name} icon={icons.add} onPress={() => setAdding(w)} />)}
      </Sheet>
      <AddToAutomation
        who={adding ? contactId : null}
        name={first}
        workflow={adding}
        locationId={locationId}
        onClose={() => setAdding(null)}
        onAdded={() => { setAdding(null); changed() }}
      />
    </>
  )
}

import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Switch, View } from 'react-native'
import { popUp } from '@/components/ask'
import type { Contact } from '@/components/contact-form'
import { Pick } from '@/components/pick'
import { PickContact } from '@/components/pick-contact'
import { Text } from '@/components/text'
import { Button, Card, Choices, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useKeepChanges } from '@/components/use-keep-changes'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import {
  ACTIONS, actionLabel, draftOf, newDraft, type Plan, type Run, runLabel, type Step, stepBlock, type StepDraft, stepText, stepToSave, triggerText, UNITS, type Workflow,
} from '@/lib/automations'
import { COLORS } from '@/lib/colors'
import { move } from '@/lib/capture'
import { type Pipeline, stageOptions } from '@/lib/deals'
import { sinceText } from '@/lib/format'
import { personName } from '@/lib/people'

const OUTCOME = { run: 'Would run', wait: 'Wait', skip: 'Would skip' }

/** Build an automation, turn it on, try it on someone and see what it did (AutomationsPage.tsx). */
export default function AutomationScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `workflows/${id}`
  const on = useLoad(async () => {
    const [{ workflow, actions }, { runs }, { pipelines }, { team }, { lists }, { contacts }] = await Promise.all([
      api.get(loc, path), api.get(loc, `${path}/runs`), api.get(loc, 'opportunities/pipelines'),
      api.get(loc, 'team'), api.get(loc, 'contact-lists'), api.getContacts(loc),
    ])
    return {
      workflow: workflow as Workflow,
      steps: (actions as Step[]).map(({ type, config }) => ({ type, config })),
      runs: runs as Run[],
      stages: stageOptions(pipelines as Pipeline[]),
      team: (team as { id: string; name: string | null }[]).map((m) => ({ id: m.id, label: m.name || 'Team member with no name' })),
      lists: (lists as { id: string; name: string }[]).map((l) => ({ id: l.id, label: l.name })),
      names: new Map((contacts as Contact[]).map((c) => [c.id, personName(c)])),
    }
  }, [loc, path])
  const [changed, setChanged] = useState<Step[] | null>(null)
  const [writing, setWriting] = useState<{ at: number; draft: StepDraft } | null>(null)
  const [picking, setPicking] = useState(false)
  const [trial, setTrial] = useState<{ who: Contact; plan: Plan } | null>(null)
  const [unsure, setUnsure] = useState(false)
  const { busy, problem, act, clear } = useAct()
  useKeepChanges(!!changed)

  const w = on.data?.workflow
  const steps = changed ?? on.data?.steps ?? []
  const stageNames = Object.fromEntries((on.data?.stages ?? []).map((s) => [s.id, s.label]))
  const people = on.data ? Object.fromEntries(on.data.team.map((m) => [m.id, m.label])) : null
  const live = w?.status === 'live'
  const listId = typeof w?.trigger_config.listId === 'string' ? w.trigger_config.listId : ''

  const patch = async (change: object) => {
    if (await act(() => api.change(loc, 'PATCH', path, change))) await on.reload()
  }
  const turnOn = () =>
    popUp('Turn this automation on?', `It starts by itself from now on: ${w ? triggerText(w, stageNames) : ''}. People already here are not added.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Turn on', onPress: () => void patch({ status: 'live' }) },
    ])
  const saveSteps = async () => {
    if (!(await act(() => api.change(loc, 'PUT', `${path}/actions`, { actions: steps })))) return
    await on.reload()
    setChanged(null)
  }
  const keepStep = () => {
    if (!writing) return
    const step = stepToSave(writing.draft)
    setChanged(writing.at < steps.length ? steps.map((s, i) => (i === writing.at ? step : s)) : [...steps, step])
    setWriting(null)
  }
  const reorder = (by: -1 | 1) => {
    if (!writing) return
    setChanged(move(steps, writing.at, by))
    setWriting(null)
  }
  const dryRun = (who: Contact) => {
    setPicking(false)
    setUnsure(false)
    void act(async () => setTrial({ who, plan: await api.change(loc, 'POST', `${path}/preview`, { contactId: who.id }) }))
  }
  const runForReal = async (who: Contact) => {
    const ran = await act(() => api.change(loc, 'POST', `${path}/run`, { contactId: who.id }))
    // A lost answer is not proof that nothing started, so it is never offered again from here.
    if (ran) setTrial(null)
    else setUnsure(true)
    await on.reload()
  }
  const draft = writing?.draft
  const set = (change: Partial<StepDraft>) => writing && setWriting({ ...writing, draft: { ...writing.draft, ...change } })
  const block = draft ? stepBlock(draft) : null

  return (
    <Screen title={w?.name ?? 'Automation'} on={on}>
      {w && (
        <>
          <Card>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-3">
                <Text className="text-base font-bold text-ink">{live ? 'Live' : 'Draft'}</Text>
                <Text className="text-xs text-slate-500">{live ? 'It starts by itself.' : 'It does not start until you turn it on.'}</Text>
              </View>
              <Switch
                accessibilityLabel="Live"
                value={live}
                disabled={busy || (!live && (!!changed || steps.length === 0))}
                trackColor={{ true: COLORS.brand[600] }}
                onValueChange={(next) => (next ? turnOn() : void patch({ status: 'draft' }))}
              />
            </View>
          </Card>
          {!writing && !trial && <Problem text={problem} />}

          <Heading>What starts it</Heading>
          <Card><Text className="text-base text-ink">{triggerText(w, stageNames)}</Text></Card>
          <Pick
            label="Who it is for"
            options={[{ id: '', label: 'Everyone' }, ...(on.data?.lists ?? [])]}
            value={listId}
            empty="A saved list that was removed"
            onChange={(next) => {
              const { listId: _old, ...rest } = w.trigger_config
              void patch({ triggerConfig: next ? { ...rest, listId: next } : rest })
            }}
          />

          <Heading>Steps</Heading>
          {steps.length === 0 && <Empty text="No steps yet. Add what should happen first." />}
          {steps.map((s, at) => (
            <Row
              key={at}
              title={`${at + 1}. ${actionLabel(s.type)}`}
              detail={stepText(s, stageNames, people)}
              onPress={() => { clear(); setWriting({ at, draft: draftOf(s) }) }}
            />
          ))}
          <Button title="Add step" tone="quiet" className="mt-2" onPress={() => { clear(); setWriting({ at: steps.length, draft: newDraft('send_sms') }) }} />
          {changed ? (
            <Button title="Save steps" className="mt-2" busy={busy} onPress={() => void saveSteps()} />
          ) : (
            steps.length > 0 && <Button title="Try it on someone" tone="quiet" className="mt-2" busy={busy} onPress={() => { clear(); setPicking(true) }} />
          )}

          <Heading>Recent runs</Heading>
          {on.data?.runs.length === 0 && <Empty text="It has not run yet." />}
          {on.data?.runs.map((r) => (
            <Card key={r.id}>
              <View className="flex-row justify-between">
                <Text className="flex-1 text-base font-bold text-ink">{r.contact_id ? (on.data?.names.get(r.contact_id) ?? 'Unknown contact') : 'No contact'}</Text>
                <Text className={`text-xs font-bold ${r.status === 'failed' ? 'text-rose-600' : 'text-slate-500'}`}>{runLabel(r.status)}</Text>
              </View>
              <Text className="mb-1 text-xs text-slate-500">{sinceText(r.started_at)}</Text>
              {r.steps.map((s, i) => (
                <Text key={i} className={`text-sm ${s.status === 'failed' ? 'text-rose-600' : 'text-slate-600'}`}>{`${s.position + 1}. ${s.detail}`}</Text>
              ))}
              {!!r.contact_id && <Button title="Open contact" tone="quiet" className="mt-3" onPress={() => router.push(`/contact/${r.contact_id}`)} />}
            </Card>
          ))}
        </>
      )}

      <Sheet open={!!writing} title={writing && writing.at < steps.length ? `Step ${writing.at + 1}` : 'Add step'} onClose={() => setWriting(null)}>
        {draft && writing && (
          <>
            <Pick label="What it does" options={ACTIONS} value={draft.type} onChange={(type) => set({ type })} />
            {draft.type === 'send_email' && <Field label="Subject" value={draft.subject} onChangeText={(subject) => set({ subject })} />}
            {(draft.type === 'add_tag' || draft.type === 'remove_tag') && <Field label="Tag" value={draft.tag} onChangeText={(tag) => set({ tag })} placeholder="lead" autoCapitalize="none" />}
            {draft.type === 'create_task' && (
              <>
                <Field label="Task" value={draft.title} onChangeText={(title) => set({ title })} placeholder="Call {{first_name}} back" />
                <Field label="Due in days (you can leave this empty)" value={draft.days} onChangeText={(days) => set({ days })} keyboardType="number-pad" />
              </>
            )}
            {draft.type === 'move_deal' && (
              <>
                <Pick label="Move it to" options={on.data?.stages ?? []} value={draft.stageId} onChange={(stageId) => set({ stageId })} empty="Pick a stage" />
                <Text className="mb-3 text-xs text-slate-500">Moves their open deal in that pipeline. Nothing moves if they have none there, or more than one.</Text>
              </>
            )}
            {draft.type === 'assign_owner' && <Pick label="Make this person the owner" options={on.data?.team ?? []} value={draft.operatorId} onChange={(operatorId) => set({ operatorId })} empty="Pick someone" />}
            {draft.type === 'notify_team' && (
              <Pick
                label="Who gets it"
                options={[{ id: 'everyone', label: 'Everyone on the team' }, { id: 'owner', label: "The contact's owner" }, ...(on.data?.team ?? [])]}
                value={draft.to}
                onChange={(to) => set({ to })}
                empty="Pick someone"
              />
            )}
            {['send_sms', 'send_email', 'notify_team'].includes(draft.type) && (
              <Field label="Message" value={draft.body} onChangeText={(body) => set({ body })} placeholder={draft.type === 'notify_team' ? '{{name}} is ready for a quote.' : 'Hi {{first_name}}, …'} multiline />
            )}
            {draft.type === 'notify_team' && <Text className="mb-3 text-xs text-slate-500">Goes to the bell and to their phones, never to the customer.</Text>}
            {draft.type === 'wait' && (
              <>
                <Field label="How long" value={draft.amount} onChangeText={(amount) => set({ amount })} keyboardType="number-pad" />
                <Choices options={UNITS} value={draft.unit} onChange={(unit) => set({ unit })} />
              </>
            )}
            <Button title={writing.at < steps.length ? 'Change step' : 'Add step'} className="mt-3" disabled={!!block} onPress={keepStep} />
            {!!block && <Text className="mt-2 text-xs text-slate-500">{block}</Text>}
            {writing.at < steps.length && (
              <>
                {writing.at > 0 && <Button title="Move up" tone="quiet" className="mt-2" onPress={() => reorder(-1)} />}
                {writing.at < steps.length - 1 && <Button title="Move down" tone="quiet" className="mt-2" onPress={() => reorder(1)} />}
                <Button title="Remove step" tone="danger" className="mt-2" onPress={() => { setChanged(steps.filter((_, i) => i !== writing.at)); setWriting(null) }} />
              </>
            )}
          </>
        )}
      </Sheet>

      <PickContact open={picking} title="Try it on who?" locationId={loc} onClose={() => setPicking(false)} onPick={dryRun} />
      <Sheet open={!!trial} title={trial ? `What it would do for ${personName(trial.who)}` : ''} onClose={() => { if (!busy) setTrial(null) }}>
        {trial && (
          <>
            <Text className="mb-3 text-sm text-slate-600">Nothing has happened yet. This only shows what would.</Text>
            {!!trial.plan.listNotice && <Text className="mb-3 text-sm text-slate-600">{trial.plan.listNotice}</Text>}
            {trial.plan.steps.map((s) => (
              <Card key={s.position}>
                <Text className="text-xs font-bold text-slate-500">{OUTCOME[s.outcome]}</Text>
                <Text className="text-base font-bold text-ink">{`${s.position + 1}. ${actionLabel(s.type)}`}</Text>
                <Text className="text-sm text-slate-600">{s.detail}</Text>
                {!!s.message && <Text className="mt-2 text-sm text-ink">{[s.message.subject, s.message.body].filter(Boolean).join('\n\n')}</Text>}
              </Card>
            ))}
            {unsure ? (
              <Problem text="We couldn't confirm the run. It may have started. Check Recent runs before you try again." />
            ) : (
              <>
                <Text className="mb-3 text-xs text-slate-500">
                  {trial.plan.sending
                    ? 'Running it for real sends its texts and emails to this person, even if the automation is a draft.'
                    : 'Running it for real does its steps, even if the automation is a draft. Texts and emails are written on the timeline, not sent.'}
                </Text>
                <Button title="Run for real" tone="danger" busy={busy} onPress={() => void runForReal(trial.who)} />
              </>
            )}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

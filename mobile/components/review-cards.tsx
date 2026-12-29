import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { TalkField } from '@/components/talk-field'
import { Text } from '@/components/text'
import { api } from '@/lib/api'
import { answerFor, type CallNote, dueAt } from '@/lib/call-notes'
import { startingValues, valueText } from '@/lib/custom-fields'
import { sourceLine } from '@/lib/next-step'
import { Suggestion } from './cards'
import { FieldBox } from './field-box'
import { Button, errorText, Field, Problem } from './ui'
import { When } from './when'
import { Who } from './whose-choice'

export interface WaitingDraft {
  id: string
  conversation_id: string
  contact_id: string | null
  contact_name: string | null
  draft_text: string
  customer_message: string | null
  in_charge?: string | null
}

/** Runs one decision at a time. A second tap waits for the first. */
function useDecide(onDone: () => void) {
  const now = useRef(false)
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const decide = async (which: 'yes' | 'no', work: () => Promise<unknown>) => {
    if (now.current) return
    now.current = true
    setBusy(which)
    setProblem(null)
    try {
      await work()
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      onDone()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      now.current = false
      setBusy(null)
    }
  }
  return { busy, problem, decide }
}

function Top({ name, onName, right, onRight }: { name: string; onName?: () => void; right: string; onRight?: () => void }) {
  return (
    <View className="mb-1 flex-row items-center justify-between">
      <Pressable accessibilityRole="button" disabled={!onName} onPress={onName} className="min-h-[44px] flex-1 justify-center">
        <Text className="text-base font-bold text-ink" numberOfLines={1}>{name}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={!onRight} onPress={onRight} className="ml-3 min-h-[44px] justify-center">
        <Text className="text-xs text-slate-500">{right}</Text>
      </Pressable>
    </View>
  )
}

function Source({ label, words }: { label: string; words: string }) {
  return (
    <View className="mb-3 rounded-xl bg-panel px-3 py-2">
      <Text className="text-xs font-bold text-slate-500">{label}</Text>
      <Text selectable className="mt-0.5 text-sm text-ink">{words}</Text>
    </View>
  )
}

/** An AI reply waiting for a person. The server decides whether it can still be sent (workflows/reply-approval/CONTEXT.md). */
export function DraftCard({ draft, who, locationId, onDone }: { draft: WaitingDraft; who: string | null; locationId: string; onDone: () => void }) {
  const router = useRouter()
  const [text, setText] = useState(draft.draft_text)
  const { busy, problem, decide } = useDecide(onDone)
  const path = `conversations/${draft.conversation_id}/reply-drafts/${draft.id}`
  return (
    <View className="mb-4 rounded-2xl border border-slate-200 bg-surface p-4 pt-2">
      <Top
        name={draft.contact_name || 'Customer'}
        onName={draft.contact_id ? () => router.push(`/contact/${draft.contact_id}`) : undefined}
        right="Open conversation"
        onRight={() => router.push(`/conversation/${draft.conversation_id}`)}
      />
      {!!who && <View className="mb-2 -mt-1"><Who name={who} /></View>}
      {!!draft.customer_message && <Source label="They wrote" words={draft.customer_message} />}
      <Suggestion state="Not sent" note="AI reply. Nothing is sent until you approve it.">
        <Field label="Reply" value={text} onChangeText={setText} multiline />
        <Problem text={problem} />
        <Button title="Approve and send" busy={busy === 'yes'} disabled={!text.trim() || !!busy} onPress={() => decide('yes', () => api.change(locationId, 'POST', `${path}/approve`, { text: text.trim() }))} />
        <Button title="Reject" tone="quiet" className="mt-2" busy={busy === 'no'} disabled={!!busy} onPress={() => decide('no', () => api.change(locationId, 'POST', `${path}/reject`))} />
      </Suggestion>
    </View>
  )
}

/** A note and next step suggested from one call or conversation. Nothing is saved until a person approves (workflows/call-follow-up/CONTEXT.md). */
export function CallNoteCard({ item, who, locationId, onDone }: { item: CallNote; who: string | null; locationId: string; onDone: () => void }) {
  const router = useRouter()
  const [note, setNote] = useState(item.note ?? '')
  const [step, setStep] = useState(item.next_step ?? '')
  const [due, setDue] = useState<Date | null>(dueAt(item.due_on))
  const [whole, setWhole] = useState(false)
  const { busy, problem, decide } = useDecide(onDone)
  const [values, setValues] = useState(() => startingValues(item.fields))
  const answer = answerFor(note, step, due, values)
  const wrote = item.source === 'messages'
  const what = wrote ? 'messages' : 'call'
  return (
    <View className="mb-4 rounded-2xl border border-slate-200 bg-surface p-4 pt-2">
      <Top name={item.contact_name || 'Contact'} onName={() => router.push(`/contact/${item.contact_id}`)} right={sourceLine(item)} />
      {!!who && <View className="mb-2 -mt-1"><Who name={who} /></View>}
      {!!item.quote && <Source label={wrote ? 'They wrote' : 'From the call'} words={`“${item.quote}”`} />}
      {!!item.words && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: whole }} onPress={() => setWhole((is) => !is)} className="mb-2 min-h-[44px] justify-center">
          <Text className="text-xs font-bold text-slate-500">{`${whole ? 'Hide' : 'Read'} the ${what}`}</Text>
          {whole && <Text className="mt-1 text-sm text-slate-600">{item.words}</Text>}
        </Pressable>
      )}
      <Suggestion state="Not saved" note="Change anything, or empty a box to leave it out.">
        <TalkField label="Note" value={note} onChangeText={setNote} maxLength={5000} />
        <Field label="Next step" value={step} onChangeText={setStep} maxLength={200} />
        {step.trim() ? <When label="Due" value={due} onChange={setDue} none="No date" /> : null}
        {item.fields.map((field) => (
          <View key={field.key} className="mb-2">
            <FieldBox field={field} value={values[field.key] ?? ''} none="Leave it out" onChange={(value) => setValues((all) => ({ ...all, [field.key]: value }))} />
            <Text className="-mt-1 mb-1 text-xs text-slate-600">{`“${field.quote}”${valueText(field.now) ? ` Replaces: ${valueText(field.now)}` : ''}`}</Text>
          </View>
        ))}
        <Problem text={problem} />
        <Button title="Approve and save" busy={busy === 'yes'} disabled={!answer || !!busy} onPress={() => decide('yes', () => api.change(locationId, 'POST', `/follow-ups/${item.id}/approve`, answer!))} />
        <Button title="Dismiss" tone="quiet" className="mt-2" busy={busy === 'no'} disabled={!!busy} onPress={() => decide('no', () => api.change(locationId, 'POST', `/follow-ups/${item.id}/dismiss`, {}))} />
      </Suggestion>
    </View>
  )
}

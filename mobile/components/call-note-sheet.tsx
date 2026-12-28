import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Text } from '@/components/text'

import { api } from '@/lib/api'
import { answerFor, type CallNote, dueAt } from '@/lib/call-notes'
import { Button, errorText, Field, Problem, Sheet } from './ui'
import { When } from './when'

/** Check a note and next step suggested from a call. Nothing is saved on the contact until "Save" is tapped. */
export function CallNoteSheet({
  item, locationId, onClose, onDone,
}: {
  item: CallNote | null
  locationId: string
  onClose: () => void
  onDone: () => void
}) {
  const [note, setNote] = useState('')
  const [step, setStep] = useState('')
  const [due, setDue] = useState<Date | null>(null)
  const [busy, setBusy] = useState<'approve' | 'dismiss' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (!item) return
    setNote(item.note ?? '')
    setStep(item.next_step ?? '')
    setDue(dueAt(item.due_on))
    setProblem(null)
  }, [item])

  const answer = answerFor(note, step, due)
  const decide = async (what: 'approve' | 'dismiss') => {
    setBusy(what)
    setProblem(null)
    try {
      await api.change(locationId, 'POST', `/follow-ups/${item!.id}/${what}`, what === 'approve' ? answer! : {})
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      onDone()
      onClose()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Sheet open={item !== null} title={item?.contact_name || 'From a call'} onClose={onClose}>
      {item?.quote ? (
        <View className="bg-zinc-900 rounded-xl px-4 py-3 mb-4">
          <Text className="text-zinc-400 text-sm">From the call</Text>
          <Text className="text-white text-base mt-1">{`“${item.quote}”`}</Text>
        </View>
      ) : null}
      <Text className="text-zinc-400 text-sm mb-3">Suggested from the call. Nothing is saved until you tap Save.</Text>
      <Field label="Note" value={note} onChangeText={setNote} multiline maxLength={5000} />
      <Field label="Next step" value={step} onChangeText={setStep} maxLength={200} />
      {step.trim() ? <When label="Due" value={due} onChange={setDue} none="No date" /> : null}
      <Problem text={problem} />
      <Button title="Save" onPress={() => decide('approve')} busy={busy === 'approve'} disabled={!answer || busy !== null} />
      <Button title="Dismiss" tone="quiet" onPress={() => decide('dismiss')} busy={busy === 'dismiss'} disabled={busy !== null} className="mt-3" />
    </Sheet>
  )
}

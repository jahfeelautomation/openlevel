import * as Haptics from 'expo-haptics'
import { useState } from 'react'
import { Text } from '@/components/text'

import { popUp } from '@/components/ask'
import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Card, Empty, errorText, Problem, Row, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { contactLine, mergeWarning, suggestKeep } from '@/lib/merge'
import { personName, sameText } from '@/lib/people'
import { useSession } from '@/app/ctx'

interface Pair {
  contacts: [Contact, Contact]
  same: string[]
}

function PairCard({ pair, locationId, onDone }: { pair: Pair; locationId: string; onDone: () => Promise<unknown> }) {
  const [keepId, setKeepId] = useState(() => suggestKeep(pair.contacts))
  const [busy, setBusy] = useState<'merge' | 'separate' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const keep = pair.contacts.find((one) => one.id === keepId)!
  const gone = pair.contacts.find((one) => one.id !== keepId)!

  const run = async (kind: 'merge' | 'separate', path: string, body: object) => {
    setBusy(kind)
    setProblem(null)
    try {
      await api.change(locationId, 'POST', path, body)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      await onDone()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const merge = () =>
    popUp('Merge these two?', mergeWarning(keep, gone), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Merge', style: 'destructive', onPress: () => void run('merge', `/contacts/${keep.id}/merge`, { fromId: gone.id }) },
    ])

  return (
    <Card className="mb-4">
      <Text className="text-ink font-bold">{sameText(pair.same)}</Text>
      <Text className="text-slate-500 text-sm mt-1 mb-3">Choose the one to keep. It gains everything from the other.</Text>
      {pair.contacts.map((one) => (
        <Row
          key={one.id}
          title={personName(one)}
          detail={contactLine(one)}
          icon={icons.person}
          dim={one.id !== keepId}
          right={<Text className="text-brand-500 font-semibold">{one.id === keepId ? 'Keep' : ''}</Text>}
          onPress={() => setKeepId(one.id)}
        />
      ))}
      <Problem text={problem} />
      <Button title="Merge" onPress={merge} busy={busy === 'merge'} disabled={!!busy} className="mt-3" />
      <Button
        title="Keep separate"
        tone="quiet"
        className="mt-3"
        busy={busy === 'separate'}
        disabled={!!busy}
        onPress={() => void run('separate', '/contacts/duplicates/keep-separate', { ids: pair.contacts.map((one) => one.id) })}
      />
    </Card>
  )
}

export default function DuplicatesScreen() {
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<Pair[]>(async () => (await api.get(loc, '/contacts/duplicates')).pairs, [loc])
  return (
    <Screen title="Possible duplicates" on={on}>
      {on.data?.map((pair) => (
        <PairCard key={pair.contacts.map((one) => one.id).join()} pair={pair} locationId={loc} onDone={on.reload} />
      ))}
      {on.data?.length === 0 && <Empty icon={icons.people} text="No duplicates. Every contact looks like a different person." />}
    </Screen>
  )
}

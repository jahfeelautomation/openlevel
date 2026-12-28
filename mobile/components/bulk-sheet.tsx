import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { Keyboard } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { type Member, teamChoices } from '@/components/tasks'
import { Button, errorText, Field, Problem, Row, Sheet, useLoad, Waiting } from '@/components/ui'
import { api } from '@/lib/api'
import { type BulkChange, type BulkCounts, changeMany, changeWarning, resultLine } from '@/lib/bulk'

type Step = 'menu' | 'tag' | 'untag' | 'owner' | 'sure' | 'done'

const TITLES = { tag: 'Add a tag', untag: 'Remove a tag', owner: 'Who looks after them' } as const

/** Change everyone picked on the contacts screen. Contract: workflows/contact-bulk/CONTEXT.md */
export function BulkSheet({
  open, locationId, picked, onClose, onDone,
}: {
  open: boolean
  locationId: string
  picked: string[]
  onClose: () => void
  /** Called after each change with anyone who was not reached. */
  onDone: (left: string[]) => void
}) {
  const [step, setStep] = useState<Step>('menu')
  const [tag, setTag] = useState('')
  const [asking, setAsking] = useState<BulkChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [undo, setUndo] = useState<string[]>([])
  const team = useLoad<Member[]>(async () => (await api.get(locationId, '/team')).team, [locationId])

  useEffect(() => {
    if (!open) return
    setStep('menu')
    setTag('')
    setAsking(null)
    setSaid('')
    setUndo([])
  }, [open])

  const run = async (change: BulkChange, ids: string[], owner?: string) => {
    if (busy) return
    setBusy(true)
    const done = await changeMany(
      ids,
      (some) => api.change(locationId, 'POST', '/contacts/bulk', { ids: some, ...change }) as Promise<BulkCounts>,
    )
    // Only when every one of them was archived here, so Undo never brings back someone archived earlier.
    const all = change.action === 'archive' && !done.unchanged && !done.missing
    setUndo(all ? ids.slice(0, ids.length - done.left.length) : [])
    setSaid(resultLine(change, done, owner))
    setBusy(false)
    setStep('done')
    void Haptics.notificationAsync(
      done.problem ? Haptics.NotificationFeedbackType.Error : Haptics.NotificationFeedbackType.Success,
    )
    onDone(done.left)
  }

  const ask = (change: BulkChange) => {
    if (!changeWarning(change, picked.length)) return void run(change, picked)
    // The tag box goes away with this step; left focused, the cursor lands in the search box behind.
    Keyboard.dismiss()
    setAsking(change)
    setStep('sure')
  }

  const title = step === 'done' ? 'Done' : step === 'sure' || step === 'menu' ? `${picked.length} selected` : TITLES[step]

  return (
    <Sheet open={open} title={title} onClose={() => !busy && onClose()}>
      {step === 'menu' && (
        <>
          <Row title="Add a tag" icon={icons.add} onPress={() => setStep('tag')} />
          <Row title="Remove a tag" icon={icons.close} onPress={() => setStep('untag')} />
          <Row title="Change who looks after them" icon={icons.people} onPress={() => setStep('owner')} />
          <Row title="Archive" icon={icons.more} onPress={() => ask({ action: 'archive' })} />
        </>
      )}
      {(step === 'tag' || step === 'untag') && (
        <>
          <Field label="Tag" value={tag} onChangeText={setTag} autoFocus autoCapitalize="none" maxLength={60} />
          <Button
            title={TITLES[step]}
            busy={busy}
            disabled={!tag.trim()}
            onPress={() => ask({ action: step, tag: tag.trim() })}
          />
        </>
      )}
      {step === 'owner' && !team.data && (team.error ? <Problem text={team.error} /> : <Waiting on={team} />)}
      {step === 'owner' &&
        team.data &&
        teamChoices(team.data).map((member) => (
          <Row
            key={member.id}
            title={member.label}
            icon={icons.person}
            onPress={() => void run({ action: 'owner', ownerId: member.id || null }, picked, member.label)}
          />
        ))}
      {step === 'sure' && asking && (
        <>
          <Text className="text-white text-base mb-4">{changeWarning(asking, picked.length)}</Text>
          <Button
            title={asking.action === 'archive' ? 'Archive' : 'Add the tag'}
            tone={asking.action === 'archive' ? 'danger' : 'main'}
            busy={busy}
            onPress={() => void run(asking, picked)}
          />
          <Button title="Cancel" tone="quiet" className="mt-3" disabled={busy} onPress={onClose} />
        </>
      )}
      {step === 'done' && (
        <>
          <Text className="text-white text-base mb-4" accessibilityLiveRegion="polite">{said}</Text>
          {undo.length > 0 && (
            <Button
              title="Undo"
              tone="quiet"
              className="mb-3"
              busy={busy}
              onPress={() => void run({ action: 'restore' }, undo)}
            />
          )}
          <Button title="Close" disabled={busy} onPress={onClose} />
        </>
      )}
    </Sheet>
  )
}

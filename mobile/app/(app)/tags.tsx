import { useState } from 'react'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'

interface Tag { tag: string; count: number }
const people = (n: number) => `${n} ${n === 1 ? 'contact' : 'contacts'}`

/** Every label on this business's contacts (src/features/tags/TagsPage.tsx). */
export default function TagsScreen() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Tag[]>(async () => (await api.get(loc, 'tags')).tags, [loc])
  const [open, setOpen] = useState<Tag | null>(null)
  const [name, setName] = useState('')
  const { busy, problem, act, clear } = useAct()
  const path = `tags/${encodeURIComponent(open?.tag ?? '')}`
  const taken = on.data?.find((t) => t.tag === name.trim() && t.tag !== open?.tag)

  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setOpen(null)
    await on.reload()
  }
  const remove = () =>
    popUp(`Delete ${open?.tag}?`, `It comes off ${people(open?.count ?? 0)}. The contacts stay.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', path)) },
    ])

  return (
    <Screen top title="Tags" on={on}>
      <Text className="mb-3 text-xs text-slate-500">Every label across your contacts. Rename one to merge it into another, or delete it from everyone.</Text>
      {on.data?.length === 0 && <Empty icon={icons.people} text="No tags yet. Tags you add to a contact, or that an automation adds, show up here." />}
      {on.data?.map((t) => (
        <Row key={t.tag} title={t.tag} detail={people(t.count)} onPress={() => { clear(); setName(t.tag); setOpen(t) }} />
      ))}
      <Sheet open={!!open} title="Tag" onClose={() => setOpen(null)}>
        <Field label="Name" value={name} onChangeText={setName} autoCapitalize="none" autoCorrect={false} />
        {taken && <Text className="mb-3 text-sm text-slate-600">{taken.tag} is already on {people(taken.count)}. Saving merges the two.</Text>}
        <Problem text={problem} />
        <Button
          title={taken ? 'Merge' : 'Save'}
          busy={busy}
          disabled={!name.trim() || name.trim() === open?.tag}
          onPress={() => void finish(() => api.change(loc, 'PATCH', path, { name: name.trim() }))}
        />
        <Button title="Delete tag" tone="quiet" className="mt-2" disabled={busy} onPress={remove} />
      </Sheet>
    </Screen>
  )
}

import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { Totals } from '@/components/payments/parts'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'

interface Community { id: string; name: string; status: string; rollup: { members: number; posts: number; topChannel: string | null } }

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Group spaces with channels, members and posts (src/features/communities/CommunitiesPage.tsx). */
export default function CommunitiesScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Community[]>(async () => (await api.get(loc, 'communities')).communities, [loc])
  const [name, setName] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const list = on.data ?? []
  const sum = (of: (c: Community) => number) => list.reduce((n, c) => n + of(c), 0)
  const create = () =>
    act(async () => {
      const { community } = await api.change(loc, 'POST', 'communities', { name: name?.trim() })
      setName(null)
      router.push(`/communities/${community.id}`)
    })
  return (
    <Screen top title="Communities" on={on}>
      <Totals list={[['Communities', list.length], ['Live', sum((c) => (c.status === 'published' ? 1 : 0))], ['Members', sum((c) => c.rollup.members)], ['Posts', sum((c) => c.rollup.posts)]]} />
      <Button title="New community" className="mb-4" onPress={() => { clear(); setName('') }} />
      {on.data?.length === 0 && <Empty icon={icons.people} text="No communities yet. Create one, add a channel, then write the first post." />}
      {list.map((c) => (
        <Row
          key={c.id}
          title={c.name}
          detail={[count(c.rollup.members, 'member'), count(c.rollup.posts, 'post'), c.rollup.topChannel && `most active in ${c.rollup.topChannel}`].filter(Boolean).join(', ')}
          right={<Text className={`text-xs font-bold ${c.status === 'published' ? 'text-emerald-700' : 'text-slate-500'}`}>{c.status === 'published' ? 'Live' : 'Draft'}</Text>}
          onPress={() => router.push(`/communities/${c.id}`)}
        />
      ))}
      <Sheet open={name !== null} title="New community" onClose={() => setName(null)}>
        <Field label="Community name" value={name ?? ''} onChangeText={setName} placeholder="Homeowners club" />
        <Problem text={problem} />
        <Button title="Create community" busy={busy} disabled={!name?.trim()} onPress={() => void create()} />
      </Sheet>
    </Screen>
  )
}

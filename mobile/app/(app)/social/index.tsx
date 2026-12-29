import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Card, Choices, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { dayLabel, sinceText } from '@/lib/format'
import { CHANNELS, type Channel, channelLabel, type Planner, type Post, postLabel, sections } from '@/lib/planner'

const COLOR: Partial<Record<Post['status'], string>> = { published: 'text-emerald-700', failed: 'text-rose-600' }

/** Plan, schedule and publish posts across channels (src/features/social/SocialPage.tsx). */
export default function SocialScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Planner>(() => api.get(loc, 'social'), [loc])
  const [channel, setChannel] = useState<Channel | null>(null)
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [platform, setPlatform] = useState(CHANNELS[0]!.id)
  const [handle, setHandle] = useState('')
  const { busy, problem, act, clear } = useAct()
  const groups = sections(on.data?.posts ?? [])

  const add = async () => {
    if (!(await act(() => api.change(loc, 'POST', 'social/accounts', { platform, handle: handle.trim() })))) return
    setAdding(false)
    await on.reload()
  }
  const connect = (a: Channel) =>
    act(async () => {
      const r = await api.change(loc, 'POST', `social/accounts/${a.id}/connect`)
      setChannel(r.account)
      setNote(r.ok ? '' : (r.message ?? r.reason ?? 'Could not check this channel.'))
      await on.reload()
    })
  const remove = async (a: Channel) => {
    if (!(await act(() => api.change(loc, 'DELETE', `social/accounts/${a.id}`)))) return
    setChannel(null)
    await on.reload()
  }
  const askToRemove = (a: Channel) =>
    popUp(`Remove ${a.handle}?`, 'Posts planned for this channel will no longer go to it. Posts already published stay up.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void remove(a) },
    ])

  const card = (p: Post) => (
    <Pressable key={p.id} accessibilityRole="button" onPress={() => router.push(`/social/${p.id}`)} className="active:opacity-70">
      <Card>
      <View className="mb-1 flex-row justify-between">
        <Text className="flex-1 text-xs text-slate-500" numberOfLines={1}>
          {p.targets.map((t) => channelLabel(t.platform)).join(', ') || 'No channel'}
        </Text>
        <Text className={`ml-2 text-xs font-bold ${COLOR[p.status] ?? 'text-slate-500'}`}>{postLabel(p.status)}</Text>
      </View>
      <Text className="text-sm text-ink" numberOfLines={3}>{p.body}</Text>
      {p.status === 'scheduled' && !!p.scheduled_at && (
        <Text className="mt-1 text-xs text-slate-500">{new Date(p.scheduled_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</Text>
      )}
      {p.status === 'published' && !!p.published_at && <Text className="mt-1 text-xs text-slate-500">{`Published ${sinceText(p.published_at)}`}</Text>}
      {p.status === 'failed' && !!p.problem && <Text className="mt-1 text-xs text-rose-600">{p.problem}</Text>}
      </Card>
    </Pressable>
  )

  return (
    <Screen top title="Social Planner" on={on}>
      <Button title="New post" className="mb-4" onPress={() => router.push('/social/new')} />
      {on.data && (
        <>
          {groups.stuck.length > 0 && <Heading>Did not go out</Heading>}
          {groups.stuck.map(card)}
          {groups.drafts.length > 0 && <Heading>Drafts</Heading>}
          {groups.drafts.map(card)}
          <Heading>Content calendar</Heading>
          {groups.days.length === 0 && <Empty icon={icons.calendar} text="Nothing scheduled yet. Write a post and pick a time." />}
          {groups.days.map((d) => (
            <View key={d.key}>
              <Text className="mb-2 text-xs font-bold text-slate-500">{dayLabel(d.at)}</Text>
              {d.posts.map(card)}
            </View>
          ))}
          {groups.published.length > 0 && <Heading>Published</Heading>}
          {groups.published.map(card)}
          <Heading>{`Channels (${on.data.rollup.connected} of ${on.data.rollup.accounts} connected)`}</Heading>
          {on.data.accounts.map((a) => (
            <Row
              key={a.id}
              title={a.handle}
              detail={channelLabel(a.platform)}
              right={<Text className={`text-xs font-bold ${a.connected ? 'text-emerald-700' : 'text-slate-500'}`}>{a.connected ? 'Connected' : 'Not connected'}</Text>}
              onPress={() => { clear(); setNote(''); setChannel(a) }}
            />
          ))}
          <Button title="Add channel" tone="quiet" className="mt-2" onPress={() => { clear(); setHandle(''); setAdding(true) }} />
        </>
      )}
      <Sheet open={adding} title="Add channel" onClose={() => setAdding(false)}>
        <Choices options={CHANNELS} value={platform} onChange={setPlatform} />
        <Field label="Page or account name" value={handle} onChangeText={setHandle} placeholder="@yourbusiness" autoCapitalize="none" />
        <Problem text={problem} />
        <Button title="Add channel" busy={busy} disabled={!handle.trim()} onPress={() => void add()} />
      </Sheet>
      <Sheet open={!!channel} title={channel?.handle ?? ''} onClose={() => setChannel(null)}>
        <Text className="mb-3 text-sm text-slate-600">
          {channel?.connected ? 'Connected. Posts can go out here.' : 'Not connected yet, so posts will not go out here.'}
        </Text>
        <Problem text={problem || note} />
        {channel && <Button title={channel.connected ? 'Check the connection' : 'Connect'} busy={busy} onPress={() => void connect(channel)} />}
        {channel && <Button title="Remove channel" tone="danger" className="mt-2" disabled={busy} onPress={() => askToRemove(channel)} />}
      </Sheet>
    </Screen>
  )
}

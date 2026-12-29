import { useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { popUp } from '@/components/ask'
import { Text } from '@/components/text'
import { Button, Card, Empty, Field, Heading, Problem, Row, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useKeepChanges } from '@/components/use-keep-changes'
import { When } from '@/components/when'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { sinceText } from '@/lib/format'
import { channelLabel, type Planner, type Post, postLabel, scheduleBlock, sendBlock } from '@/lib/planner'

interface Draft { body: string; photo: string; channels: string[]; when: Date | null }
const open = (p?: Post): Draft => ({
  body: p?.body ?? '', photo: p?.media_url ?? '', channels: p?.targets.map((t) => t.accountId) ?? [],
  when: p?.scheduled_at ? new Date(p.scheduled_at) : null,
})

/** Write a post, pick its channels, then keep it, schedule it or publish it (PostComposer.tsx). */
export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Planner>(() => api.get(loc, 'social'), [loc])
  const [draft, setDraft] = useState<Draft | null>(null)
  const leave = useKeepChanges(!!draft)
  // A new post is saved once, so a second try after a failed publish does not make another copy.
  const [saved, setSaved] = useState<string | null>(id === 'new' ? null : id)
  const { busy, problem, act } = useAct()
  const post = on.data?.posts.find((p) => p.id === saved)
  const now = draft ?? open(post)
  const set = (change: Partial<Draft>) => setDraft({ ...now, ...change })
  const accounts = on.data?.accounts ?? []
  const picked = accounts.filter((a) => now.channels.includes(a.id))
  const locked = post?.status === 'published' || post?.status === 'publishing'

  const save = async (): Promise<string> => {
    const words = { body: now.body.trim(), mediaUrl: now.photo.trim() || null, accountIds: picked.map((a) => a.id) }
    if (saved) {
      await api.change(loc, 'PATCH', `social/posts/${saved}`, words)
      return saved
    }
    const made = (await api.change(loc, 'POST', 'social/posts', words)).post.id as string
    setSaved(made)
    return made
  }
  const finish = async (work: (id: string) => Promise<unknown>) => {
    if (await act(async () => { await work(await save()) })) leave()
    else void on.reload()
  }
  /** With no time picked it stays, or goes back to being, a draft. */
  const keep = () => finish(async (key) => { if (post) await api.change(loc, 'PATCH', `social/posts/${key}`, { scheduledAt: null }) })
  const schedule = () => finish((key) => api.change(loc, 'POST', `social/posts/${key}/schedule`, { scheduledAt: now.when?.toISOString() }))
  const publish = async () => {
    let missed = 0
    const sent = await act(async () => {
      const r = await api.change(loc, 'POST', `social/posts/${await save()}/publish`)
      missed = r.delivery.failed
    })
    await on.reload()
    if (!sent) return
    setDraft(null)
    if (!missed) leave()
  }
  const names = picked.map((a) => `${a.handle} on ${channelLabel(a.platform)}`).join(', ')
  const askToPublish = () =>
    popUp('Publish this post now?', `It goes out right away, for everyone to see, to ${names}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Publish', onPress: () => void publish() },
    ])
  const remove = async () => {
    if (await act(() => api.change(loc, 'DELETE', `social/posts/${saved}`))) leave()
  }
  const askToDelete = () =>
    popUp('Delete this post?', post?.status === 'published' ? 'It is removed from OpenLevel only. It stays up on your channels.' : 'It will not go out.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove() },
    ])

  const sendProblem = sendBlock(now.body, picked.map((a) => a.id))
  const timeProblem = scheduleBlock(now.body, picked.map((a) => a.id), now.when, new Date())

  return (
    <Screen title={post ? postLabel(post.status) : 'New post'} on={on}>
      {on.data && saved && !post && <Empty text="This post is no longer here." />}
      {on.data && locked && post && (
        <>
          <Card>
            <Text className="text-base text-ink">{post.body}</Text>
            {!!post.published_at && <Text className="mt-2 text-xs text-slate-500">{`Published ${sinceText(post.published_at)}`}</Text>}
          </Card>
          <Heading>Where it went</Heading>
          {post.targets.map((t) => (
            <Row
              key={t.accountId}
              title={t.handle ?? 'Removed channel'}
              detail={t.detail ?? channelLabel(t.platform)}
              right={<Text className={`text-xs font-bold ${t.status === 'failed' ? 'text-rose-600' : 'text-slate-500'}`}>{t.status === 'failed' ? 'Did not go out' : t.status === 'published' ? 'Published' : 'Not recorded'}</Text>}
            />
          ))}
        </>
      )}
      {on.data && !locked && (!saved || post) && (
        <>
          {!!post?.problem && <Problem text={`Did not go out. ${post.problem}`} />}
          <Field label="Post" value={now.body} onChangeText={(body) => set({ body })} placeholder="What do you want to say?" multiline />
          <Field label="Photo web address" value={now.photo} onChangeText={(photo) => set({ photo })} placeholder="https://" autoCapitalize="none" keyboardType="url" />
          <Text className="-mt-1 mb-3 text-xs text-slate-500">Instagram needs a photo. The others can go without one.</Text>
          <Heading>Channels</Heading>
          {accounts.length === 0 && <Empty text="Add a channel on the Social Planner page first." />}
          {accounts.map((a) => (
            <Row
              key={a.id}
              title={a.handle}
              detail={a.connected ? channelLabel(a.platform) : `${channelLabel(a.platform)} · Not connected yet, so it will not go out here`}
              ticked={now.channels.includes(a.id)}
              onPress={() => set({ channels: now.channels.includes(a.id) ? now.channels.filter((c) => c !== a.id) : [...now.channels, a.id] })}
            />
          ))}
          <Heading>When</Heading>
          <When label="Goes out" none="Not yet" value={now.when} onChange={(when) => set({ when })} />
          <Problem text={problem} />
          {now.when && <Button title="Schedule" busy={busy} disabled={!!timeProblem} onPress={() => void schedule()} />}
          {now.when && !!timeProblem && <Text className="mt-2 text-xs text-slate-500">{timeProblem}</Text>}
          <Button title="Publish now" tone="quiet" className="mt-2" busy={busy} disabled={!!sendProblem} onPress={askToPublish} />
          {!now.when && !!sendProblem && <Text className="mt-2 text-xs text-slate-500">{sendProblem}</Text>}
          {!now.when && <Button title={post && post.status !== 'draft' ? 'Take off the calendar and keep as a draft' : 'Save draft'} tone="quiet" className="mt-2" busy={busy} disabled={!now.body.trim()} onPress={() => void keep()} />}
        </>
      )}
      {locked && <Problem text={problem} />}
      {post && post.status !== 'publishing' && <Button title="Delete post" tone="danger" className="mt-6" disabled={busy} onPress={askToDelete} />}
    </Screen>
  )
}

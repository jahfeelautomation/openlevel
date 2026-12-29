import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Button, Card, Field, Heading, Problem, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'
import type { Detail } from './[id]'

/** One community post: read it, pin it, edit it, and answer in the comments. */
export default function CommunityPostScreen() {
  const { community, id } = useLocalSearchParams<{ community: string; id: string }>()
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const path = `communities/${community}/posts/${id}`
  const on = useLoad<Detail>(() => api.get(loc, `communities/${community}`), [loc, community])
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null)
  const [comment, setComment] = useState('')
  const [author, setAuthor] = useState('')
  const { busy, problem, act, clear } = useAct()
  const post = on.data?.posts.find((p) => p.id === id)
  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    const ok = await act(work)
    await on.reload()
    if (ok) done?.()
  }
  const remove = () =>
    popUp('Delete this post?', 'Its comments and likes are gone for good too.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void act(() => api.change(loc, 'DELETE', path)).then((ok) => ok && router.back()) },
    ])
  const removeComment = (comment: string) =>
    popUp('Delete this comment?', 'It is gone for good.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run(() => api.change(loc, 'DELETE', `${path}/comments/${comment}`)) },
    ])
  return (
    <Screen title={post?.channelName ?? 'Post'} on={on}>
      {on.data && !post && <Text className="text-sm text-slate-500">This post was deleted.</Text>}
      {post && (
        <>
          <Card>
            {!!post.title && <Text className="mb-1 text-lg font-bold text-ink">{post.title}</Text>}
            <Text className="mb-3 text-xs text-slate-500">{[post.pinned && 'Pinned', post.authorName ?? 'No author', ago(post.created_at), `${post.likes} ${post.likes === 1 ? 'like' : 'likes'}`].filter(Boolean).join(', ')}</Text>
            <Text selectable className="text-sm text-ink">{post.body}</Text>
            <View className="mt-4 flex-row gap-2">
              <Button className="flex-1" title={post.pinned ? 'Unpin' : 'Pin to top'} tone="quiet" busy={busy} onPress={() => void run(() => api.change(loc, 'POST', `${path}/pin`, { pinned: !post.pinned }))} />
              <Button className="flex-1" title="Edit" tone="quiet" onPress={() => { clear(); setDraft({ title: post.title ?? '', body: post.body }) }} />
            </View>
          </Card>
          {!draft && <Problem text={problem} />}
          <Heading>Comments</Heading>
          {post.commentThread.length === 0 && <Text className="mb-3 text-sm text-slate-500">No comments yet.</Text>}
          {post.commentThread.map((c) => (
            <Card key={c.id}>
              <Text className="text-xs text-slate-500">{`${c.authorName ?? 'No name'}, ${ago(c.created_at)}`}</Text>
              <Text className="mt-1 text-sm text-ink">{c.body}</Text>
              <Pressable accessibilityRole="button" hitSlop={8} className="mt-2 self-start active:opacity-70" onPress={() => removeComment(c.id)}>
                <Text className="text-xs font-bold text-rose-600">Delete</Text>
              </Pressable>
            </Card>
          ))}
          <Field label="Add a comment" value={comment} onChangeText={setComment} multiline />
          <Pick label="Comment as" options={[{ id: '', label: 'No name' }, ...(on.data?.members ?? []).map((m) => ({ id: m.id, label: m.name }))]} value={author} onChange={setAuthor} />
          <Button title="Comment" busy={busy} disabled={!comment.trim()} onPress={() => void run(() => api.change(loc, 'POST', `${path}/comments`, { body: comment.trim(), memberId: author || null }), () => setComment(''))} />
          <Button className="mt-8" title="Delete post" tone="danger" busy={busy} onPress={remove} />
          <Sheet open={!!draft} title="Edit post" onClose={() => setDraft(null)}>
            <Field label="Title (optional)" value={draft?.title ?? ''} onChangeText={(title) => setDraft((d) => d && { ...d, title })} />
            <Field label="Post" value={draft?.body ?? ''} onChangeText={(body) => setDraft((d) => d && { ...d, body })} multiline />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!draft?.body.trim()} onPress={() => void run(() => api.change(loc, 'PATCH', path, { title: draft?.title.trim() || null, body: draft?.body.trim() }), () => setDraft(null))} />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

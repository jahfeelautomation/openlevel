import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Linking, Share, View } from 'react-native'
import { popUp } from '@/components/ask'
import { Text } from '@/components/text'
import { Button, Card, Field, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api, BASE_URL } from '@/lib/api'
import { slugify } from '@/lib/capture'

interface Post { id: string; title: string; slug: string; excerpt: string | null; body: string | null; cover_image_url: string | null; author: string | null; status: string; readingMinutes: number; link: string }
const words = (p: Post) => ({ title: p.title, slug: p.slug, author: p.author ?? '', excerpt: p.excerpt ?? '', coverImageUrl: p.cover_image_url ?? '', body: p.body ?? '' })

/** Write, publish or delete one post (src/features/blog/PostEditor.tsx). */
export default function PostScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `blog/${id}`
  const on = useLoad<Post>(async () => (await api.get(loc, path)).post, [loc, path])
  const [draft, setDraft] = useState<ReturnType<typeof words> | null>(null)
  const { busy, problem, act } = useAct()
  const post = on.data
  const now = draft ?? (post ? words(post) : null)
  const live = post?.status === 'published'
  const url = post ? new URL(post.link, BASE_URL).href : ''
  const set = (change: Partial<ReturnType<typeof words>>) => now && setDraft({ ...now, ...change })

  const save = async () => {
    if (!now) return
    const orNone = (text: string) => text.trim() || null
    const body = { title: now.title.trim(), slug: slugify(now.slug), author: orNone(now.author), excerpt: orNone(now.excerpt), coverImageUrl: orNone(now.coverImageUrl), body: orNone(now.body) }
    if (!(await act(() => api.change(loc, 'PATCH', path, body)))) return
    await on.reload()
    setDraft(null)
  }
  const publish = async () => {
    if (await act(() => api.change(loc, 'PATCH', path, { status: live ? 'draft' : 'published' }))) await on.reload()
  }
  const askToPublish = () =>
    popUp(live ? 'Take this post down?' : 'Publish this post?', live ? 'Its link stops working until you publish it again.' : 'Anyone with the link can read it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: live ? 'Take it down' : 'Publish', onPress: () => void publish() },
    ])
  const remove = () =>
    popUp('Delete this post?', 'It is gone for good.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void act(() => api.change(loc, 'DELETE', path)).then((ok) => ok && router.back()) },
    ])

  return (
    <Screen title={post?.title ?? 'Post'} on={on}>
      {post && now && (
        <>
          <Card>
            <Text className="text-base font-bold text-ink">{live ? 'Published' : 'Private draft'}</Text>
            <Text className="mb-3 text-xs text-slate-500">{post.readingMinutes ? `${post.readingMinutes} min read` : 'Nothing written yet'}</Text>
            {live && (
              <View className="mb-2 gap-2">
                <Text selectable className="text-xs text-slate-600">{url}</Text>
                <Button title="Share the link" onPress={() => void Share.share({ message: url })} />
                <Button title="View it" tone="quiet" onPress={() => void Linking.openURL(url)} />
              </View>
            )}
            <Button title={live ? 'Take it down' : 'Publish'} tone={live ? 'quiet' : 'main'} busy={busy} disabled={!!draft} onPress={askToPublish} />
            {!!draft && <Text className="mt-2 text-xs text-slate-500">Save your changes first.</Text>}
          </Card>
          <Field label="Title" value={now.title} onChangeText={(title) => set({ title })} />
          <Field label="Post" value={now.body} onChangeText={(body) => set({ body })} multiline textAlignVertical="top" style={{ minHeight: 260 }} />
          <Field label="Short summary" value={now.excerpt} onChangeText={(excerpt) => set({ excerpt })} multiline />
          <Field label="Author" value={now.author} onChangeText={(author) => set({ author })} />
          <Field label="Cover picture address" value={now.coverImageUrl} onChangeText={(coverImageUrl) => set({ coverImageUrl })} placeholder="https://" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
          <Field label="Web address" value={now.slug} onChangeText={(slug) => set({ slug })} onEndEditing={() => set({ slug: slugify(now.slug) })} autoCapitalize="none" autoCorrect={false} />
          <Problem text={problem} />
          <Button title={draft ? 'Save changes' : 'Saved'} busy={busy} disabled={!draft || !now.title.trim() || !slugify(now.slug)} onPress={() => void save()} />
          <Button className="mt-2" title="Delete post" tone="quiet" disabled={busy} onPress={remove} />
        </>
      )}
    </Screen>
  )
}

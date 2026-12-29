import { useRouter } from 'expo-router'
import { useState } from 'react'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { blogLine } from '@/lib/capture'

interface Post { id: string; title: string; excerpt: string | null; status: string; readingMinutes: number }

/** Every post on this business's blog (src/features/blog/BlogPage.tsx). */
export default function BlogScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Post[]>(async () => (await api.get(loc, 'blog')).posts, [loc])
  const [title, setTitle] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const create = () =>
    act(async () => {
      const { post } = await api.change(loc, 'POST', 'blog', { title: title?.trim() })
      setTitle(null)
      void on.reload()
      router.push(`/blog/${post.id}`)
    })
  return (
    <Screen top title="Blog" on={on}>
      <Text className="mb-3 text-xs text-slate-500">{blogLine(on.data ?? [])}.</Text>
      <Button title="New post" className="mb-4" onPress={() => { clear(); setTitle('') }} />
      {on.data?.length === 0 && <Empty icon={icons.note} text="No posts yet. A new one stays private until you publish it." />}
      {on.data?.map((post) => (
        <Row
          key={post.id}
          title={post.title}
          detail={post.readingMinutes ? `${post.readingMinutes} min read` : 'Nothing written yet'}
          right={<Text className={`text-xs font-bold ${post.status === 'published' ? 'text-emerald-700' : 'text-slate-500'}`}>{post.status === 'published' ? 'Published' : 'Draft'}</Text>}
          onPress={() => router.push(`/blog/${post.id}`)}
        />
      ))}
      <Sheet open={title !== null} title="New post" onClose={() => setTitle(null)}>
        <Field label="Title" value={title ?? ''} onChangeText={setTitle} />
        <Problem text={problem} />
        <Button title="Create draft" busy={busy} disabled={!title?.trim()} onPress={() => void create()} />
      </Sheet>
    </Screen>
  )
}

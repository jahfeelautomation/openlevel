import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { slugify, typedSlug } from '@/lib/capture'

interface Funnel { id: string; name: string; status: string; step_count: number }

/** Every funnel, and a way to start one (src/features/sites/SitesPage.tsx). */
export default function SitesScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Funnel[]>(async () => (await api.get(loc, 'funnels')).funnels, [loc])
  const [name, setName] = useState<string | null>(null)
  const [slug, setSlug] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const address = slug ?? slugify(name ?? '')
  const create = () =>
    act(async () => {
      const { funnel } = await api.change(loc, 'POST', 'funnels', { name: name?.trim(), slug: slugify(address) })
      setName(null)
      void on.reload()
      router.push(`/sites/${funnel.id}`)
    })
  return (
    <Screen top title="Sites & Funnels" on={on}>
      <Text className="mb-3 text-xs text-slate-500">Landing pages that turn visitors into contacts.</Text>
      <Button title="New funnel" className="mb-4" onPress={() => { clear(); setSlug(null); setName('') }} />
      {on.data?.length === 0 && <Empty icon={icons.note} text="No funnels yet. Create one to capture leads." />}
      {on.data?.map((funnel) => (
        <Row
          key={funnel.id}
          title={funnel.name}
          detail={`${funnel.step_count} ${funnel.step_count === 1 ? 'page' : 'pages'}`}
          right={<Text className={`text-xs font-bold ${funnel.status === 'published' ? 'text-emerald-700' : 'text-slate-500'}`}>{funnel.status === 'published' ? 'Live' : 'Draft'}</Text>}
          onPress={() => router.push(`/sites/${funnel.id}`)}
        />
      ))}
      <Sheet open={name !== null} title="New funnel" onClose={() => setName(null)}>
        <Text className="mb-3 text-xs text-slate-500">It starts with an opt-in page and a thank-you page. You can change both.</Text>
        <Field label="Name" value={name ?? ''} onChangeText={setName} placeholder="Cash offer" />
        <Field label="Web address" value={address} onChangeText={(text) => setSlug(typedSlug(text))} autoCapitalize="none" autoCorrect={false} placeholder="cash-offer" />
        <Problem text={problem} />
        <Button title="Create funnel" busy={busy} disabled={!name?.trim() || !slugify(address)} onPress={() => void create()} />
      </Sheet>
    </Screen>
  )
}

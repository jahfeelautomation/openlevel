import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Switch, View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Card, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api, BASE_URL } from '@/lib/api'
import { COLORS } from '@/lib/colors'
import { freePath, type Page, PAGE_TYPES } from '@/lib/sites'

interface Step extends Page { id: string; submissions: number; position: number }

/** One funnel: whether it is live, its link, and its pages in order. */
export default function FunnelScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const path = `funnels/${id}`
  const on = useLoad(async () => (await api.get(loc, path)) as { funnel: { name: string; slug: string; status: string }; steps: Step[] }, [loc, path])
  const [name, setName] = useState<string | null>(null)
  const { busy, problem, act } = useAct()

  const funnel = on.data?.funnel
  const steps = on.data?.steps ?? []
  const live = funnel?.status === 'published'
  const patch = async (body: object) => {
    const ok = await act(() => api.change(loc, 'PATCH', path, body))
    if (ok) await on.reload()
    return ok
  }
  const turn = (next: boolean) =>
    next
      ? popUp('Put this funnel live?', 'Anyone with the link can open it, and anyone who fills it in becomes a contact.', [
          { text: 'Not yet', style: 'cancel' },
          { text: 'Put it live', onPress: () => void patch({ status: 'published' }) },
        ])
      : popUp('Take it down?', 'The link stops working until you put it live again.', [
          { text: 'Keep it live', style: 'cancel' },
          { text: 'Take it down', style: 'destructive', onPress: () => void patch({ status: 'draft' }) },
        ])
  const open = (step: string) => router.push({ pathname: '/sites/page', params: { funnel: id, id: step } })
  const add = () =>
    act(async () => {
      const position = Math.max(-1, ...steps.map((s) => s.position)) + 1
      const { step } = await api.change(loc, 'POST', `${path}/steps`, {
        name: 'New page', type: 'sales', path: freePath(steps.map((s) => s.path)), position, content: { headline: 'New page', body: '' },
      })
      open(step.id)
    })

  return (
    <Screen title={funnel?.name ?? 'Funnel'} on={on}>
      {funnel && (
        <>
          <Card>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-3">
                <Text className="text-base font-bold text-ink">{live ? 'Live' : 'Draft'}</Text>
                <Text className="text-xs text-slate-500">{live ? 'Anyone with the link can open it.' : 'Nobody can open it until you put it live.'}</Text>
              </View>
              <Switch accessibilityLabel="Live" value={live} disabled={busy} trackColor={{ true: COLORS.brand[600] }} onValueChange={turn} />
            </View>
            {live && <View className="mt-3"><ShareLink url={`${BASE_URL}/api/public/f/${loc}/${funnel.slug}`} /></View>}
          </Card>
          <Problem text={name === null ? problem : null} />
          <Heading>Pages, in order</Heading>
          {steps.map((step, at) => (
            <Row
              key={step.id}
              title={`${at + 1}. ${step.name}`}
              detail={`${PAGE_TYPES.find((t) => t.id === step.type)?.label ?? step.type}${step.type === 'opt_in' ? `, ${step.submissions} ${step.submissions === 1 ? 'sign-up' : 'sign-ups'}` : ''}`}
              onPress={() => open(step.id)}
            />
          ))}
          <Button className="mt-2" title="Add a page" tone="quiet" busy={busy} onPress={() => void add()} />
          <Button className="mt-2" title="Rename funnel" tone="quiet" onPress={() => setName(funnel.name)} />
          <Sheet open={name !== null} title="Rename funnel" onClose={() => setName(null)}>
            <Field label="Name (only you see this)" value={name ?? ''} onChangeText={setName} />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!name?.trim()} onPress={() => void patch({ name: name?.trim() }).then((ok) => ok && setName(null))} />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

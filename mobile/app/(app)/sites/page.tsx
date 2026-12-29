import { useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { Questions } from '@/components/capture'
import { Text } from '@/components/text'
import { Button, Choices, Field, Heading, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useKeepChanges } from '@/components/use-keep-changes'
import { api } from '@/lib/api'
import { slugify, typedSlug } from '@/lib/capture'
import { COLORS } from '@/lib/colors'
import { type Page, PAGE_TYPES, pageBlock, pageShows } from '@/lib/sites'

/** One page of a funnel: what it says, what it asks, and how it looks. */
export default function PageScreen() {
  const { funnel, id } = useLocalSearchParams<{ funnel: string; id: string }>()
  const location = useSession().location
  const loc = location?.id ?? ''
  const on = useLoad(async () => (await api.get(loc, `funnels/${funnel}`)).steps as (Page & { id: string })[], [loc, funnel])
  const [draft, setDraft] = useState<Page | null>(null)
  const { busy, problem, act } = useAct()
  const leave = useKeepChanges(!!draft)
  const saved = on.data?.find((s) => s.id === id)
  const now = draft ?? saved
  const set = (change: Partial<Page>) => now && setDraft({ name: now.name, path: now.path, type: now.type, content: now.content, ...change })
  const write = (change: Partial<Page['content']>) => now && set({ content: { ...now.content, ...change } })
  const block = now ? pageBlock(now, (on.data ?? []).filter((s) => s.id !== id).map((s) => s.path)) : null
  const shows = pageShows(now?.type ?? '')
  const save = async () => {
    if (!now) return
    const body = { name: now.name.trim(), path: slugify(now.path), type: now.type, content: now.content }
    if (await act(() => api.change(loc, 'PATCH', `funnels/${funnel}/steps/${id}`, body))) leave()
  }
  const color = typeof location?.branding?.color === 'string' ? location.branding.color : COLORS.brand[600]

  return (
    <Screen title={saved?.name ?? 'Page'} on={on}>
      {on.data && !saved && <Text className="text-sm text-slate-500">This page is not here any more.</Text>}
      {now && (
        <>
          <Heading>How it looks</Heading>
          <Preview page={now} color={color} />
          <Heading>Page</Heading>
          <Field label="Name (only you see this)" value={now.name} onChangeText={(name) => set({ name })} />
          <Field label="Web address" value={now.path} onChangeText={(path) => set({ path: typedSlug(path) })} autoCapitalize="none" autoCorrect={false} />
          <Choices options={PAGE_TYPES} value={now.type} onChange={(type) => set({ type })} />
          <Heading>What it says</Heading>
          <Field label="Headline" value={now.content.headline ?? ''} onChangeText={(headline) => write({ headline })} />
          {shows.subhead && <Field label="Line under the headline" value={now.content.subhead ?? ''} onChangeText={(subhead) => write({ subhead })} />}
          {shows.body && <Field label="Text" value={now.content.body ?? ''} onChangeText={(body) => write({ body })} multiline />}
          {shows.cta && <Field label="Button" value={now.content.cta ?? ''} onChangeText={(cta) => write({ cta })} placeholder={now.type === 'sales' ? 'Buy now' : 'Get my offer'} />}
          {shows.questions && (
            <>
              <Field label="Tag to add to the contact" value={now.content.tag ?? ''} onChangeText={(tag) => write({ tag })} autoCapitalize="none" placeholder="lead" />
              <Text className="mb-3 text-xs text-slate-500">Everyone who signs up here gets this tag, which can start an automation.</Text>
              <Heading>What it asks</Heading>
              <Questions list={now.content.fields ?? []} onChange={(fields) => write({ fields })} types={false} />
            </>
          )}
          <Problem text={problem ?? (draft ? block : null)} />
          <Button className="mt-4" title={draft ? 'Save changes' : 'Saved'} busy={busy} disabled={!draft || !!block} onPress={() => void save()} />
        </>
      )}
    </Screen>
  )
}

/** The page as a visitor sees it (src/features/sites/FunnelPreview.tsx). */
function Preview({ page, color }: { page: Page; color: string }) {
  const { headline, subhead, body, cta, fields } = page.content
  const shows = pageShows(page.type)
  return (
    <View className="mb-4 rounded-2xl border border-slate-200 bg-white p-5">
      <Text className="text-center text-xl font-bold text-ink">{headline || (page.type === 'thank_you' ? 'Thank you!' : 'Your headline goes here')}</Text>
      {shows.subhead && !!subhead && <Text className="mt-2 text-center text-sm text-slate-500">{subhead}</Text>}
      {shows.body && !!body && <Text className="mt-3 text-center text-sm text-slate-600">{body}</Text>}
      {shows.questions && !fields?.length && <Text className="mt-4 text-center text-xs text-slate-500">Add a question to start getting leads.</Text>}
      {shows.questions && fields?.map((q, at) => (
        <View key={at} className="mt-3 rounded-lg border border-slate-200 bg-surface px-3 py-2">
          <Text className="text-sm text-slate-500">{q.label}{q.required ? ' *' : ''}</Text>
        </View>
      ))}
      {shows.cta && (
        <View className="mt-4 items-center rounded-lg px-4 py-3" style={{ backgroundColor: color }}>
          <Text className="text-sm font-bold text-white">{cta || (page.type === 'sales' ? 'Buy now' : 'Submit')}</Text>
        </View>
      )}
    </View>
  )
}

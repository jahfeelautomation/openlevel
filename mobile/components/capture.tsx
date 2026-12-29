import * as Clipboard from 'expo-clipboard'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Linking, Share, Switch, View } from 'react-native'
import { useSession } from '@/app/ctx'
import { api, BASE_URL } from '@/lib/api'
import { addQuestion, answers, type Capture, type Content, FIELD_TYPES, move, type Question, questions, relabel, retype, slugify, type Step } from '@/lib/capture'
import { COLORS } from '@/lib/colors'
import { sinceText } from '@/lib/format'
import { icons } from './icons'
import { Text } from './text'
import { Button, Card, Choices, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from './ui'
import { useAct } from './use-act'

export type Kind = 'form' | 'survey'
interface Reply { id: string; contact_id: string | null; values: Record<string, unknown>; created_at: string }

const WORDS = {
  form: { title: 'Forms', about: 'Forms you put on a page or send as a link. Every answer is kept here and on the contact.', none: 'No forms yet. Create one to capture leads.' },
  survey: { title: 'Surveys', about: 'Questions asked in steps. Every answer is kept here and on the contact.', none: 'No surveys yet. Create one to start asking.' },
}
const replies = (n: number) => `${n} ${n === 1 ? 'reply' : 'replies'}`

/** Every form or survey, and a way to make one (FormsPage.tsx, SurveysPage.tsx). */
export function CaptureList({ kind }: { kind: Kind }) {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Capture[]>(async () => (await api.get(loc, `${kind}s`))[`${kind}s`], [loc])
  const [name, setName] = useState<string | null>(null)
  const [slug, setSlug] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const address = slug ?? slugify(name ?? '')
  const create = () =>
    act(async () => {
      const made = (await api.change(loc, 'POST', `${kind}s`, { name: name?.trim(), slug: address }))[kind] as Capture
      setName(null)
      void on.reload()
      router.push(kind === 'form' ? `/forms/${made.id}` : `/surveys/${made.id}`)
    })
  return (
    <Screen top title={WORDS[kind].title} on={on}>
      <Text className="mb-3 text-xs text-slate-500">{WORDS[kind].about}</Text>
      <Button title={`New ${kind}`} className="mb-4" onPress={() => { clear(); setSlug(null); setName('') }} />
      {on.data?.length === 0 && <Empty icon={icons.note} text={WORDS[kind].none} />}
      {on.data?.map((item) => (
        <Row
          key={item.id}
          title={item.name}
          detail={replies(item.submissions)}
          right={<Text className={`text-xs font-bold ${item.status === 'published' ? 'text-emerald-700' : 'text-slate-500'}`}>{item.status === 'published' ? 'Live' : 'Draft'}</Text>}
          onPress={() => router.push(kind === 'form' ? `/forms/${item.id}` : `/surveys/${item.id}`)}
        />
      ))}
      <Sheet open={name !== null} title={`New ${kind}`} onClose={() => setName(null)}>
        <Field label="Name" value={name ?? ''} onChangeText={setName} placeholder="Get your cash offer" />
        <Field label="Web address" value={address} onChangeText={(text) => setSlug(slugify(text))} autoCapitalize="none" autoCorrect={false} placeholder="cash-offer" />
        <Problem text={problem} />
        <Button title={`Create ${kind}`} busy={busy} disabled={!name?.trim() || !address} onPress={() => void create()} />
      </Sheet>
    </Screen>
  )
}

/** One form or survey: its replies, its link, and what it asks. */
export function CaptureScreen({ kind }: { kind: Kind }) {
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `${kind}s/${id}`
  const on = useLoad(async () => {
    const found = await api.get(loc, path)
    return { item: found[kind] as Capture, replies: found.submissions as Reply[] }
  }, [loc, path])
  const [draft, setDraft] = useState<{ name: string; content: Content } | null>(null)
  const [copied, setCopied] = useState(false)
  const { busy, problem, act } = useAct()
  const item = on.data?.item
  const now = draft ?? (item ? { name: item.name, content: item.content } : null)
  const live = item?.status === 'published'
  const url = item ? `${BASE_URL}/api/public/${kind}s/${loc}/${item.slug}` : ''
  const set = (change: Partial<Content>) => now && setDraft({ ...now, content: { ...now.content, ...change } })
  const save = async (body: object, keepDraft = false) => {
    if (!(await act(() => api.change(loc, 'PATCH', path, body)))) return
    await on.reload()
    if (!keepDraft) setDraft(null)
  }
  const steps = now?.content.steps ?? []
  const setStep = (at: number, change: Partial<Step>) => set({ steps: steps.map((s, i) => (i === at ? { ...s, ...change } : s)) })

  return (
    <Screen title={item?.name ?? (kind === 'form' ? 'Form' : 'Survey')} on={on}>
      {item && now && (
        <>
          <Card>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-3">
                <Text className="text-base font-bold text-ink">{live ? 'Live' : 'Draft'}</Text>
                <Text className="text-xs text-slate-500">{live ? 'Anyone with the link can fill it in.' : 'Nobody can open it until you turn it on.'}</Text>
              </View>
              <Switch
                accessibilityLabel="Live"
                value={live}
                disabled={busy}
                trackColor={{ true: COLORS.brand[600] }}
                onValueChange={(next) => void save({ status: next ? 'published' : 'draft' }, true)}
              />
            </View>
            {live && (
              <View className="mt-3 gap-2">
                <Text selectable className="text-xs text-slate-600">{url}</Text>
                <Button title="Share the link" onPress={() => void Share.share({ message: url })} />
                <View className="flex-row gap-2">
                  <Button className="flex-1" title={copied ? 'Copied' : 'Copy'} tone="quiet" onPress={() => void Clipboard.setStringAsync(url).then(setCopied)} />
                  <Button className="flex-1" title="Open it" tone="quiet" onPress={() => void Linking.openURL(url)} />
                </View>
              </View>
            )}
          </Card>
          <Problem text={problem} />
          <Replies asked={questions(item.content)} list={on.data?.replies ?? []} />

          <Heading>What people see</Heading>
          <Field label="Name (only you see this)" value={now.name} onChangeText={(name) => setDraft({ ...now, name })} />
          <Field label="Headline" value={now.content.headline ?? ''} onChangeText={(headline) => set({ headline })} />
          <Field label="Line under the headline" value={now.content.subhead ?? ''} onChangeText={(subhead) => set({ subhead })} />
          <Field label="Button" value={now.content.cta ?? ''} onChangeText={(cta) => set({ cta })} placeholder="Submit" />
          <Field label="Message after sending" value={now.content.successMessage ?? ''} onChangeText={(successMessage) => set({ successMessage })} multiline />
          <Field label="Tag to add to the contact" value={now.content.tag ?? ''} onChangeText={(tag) => set({ tag })} autoCapitalize="none" placeholder="lead" />

          <Heading>{kind === 'form' ? 'Questions' : 'Steps'}</Heading>
          {kind === 'form' && <Questions list={now.content.fields ?? []} onChange={(fields) => set({ fields })} types={false} />}
          {kind === 'survey' && steps.map((step, at) => (
            <Card key={step.id ?? at}>
              <Field label={`Step ${at + 1}`} value={step.title ?? ''} onChangeText={(title) => setStep(at, { title })} placeholder="Step title" />
              <Field label="Line under it" value={step.subtitle ?? ''} onChangeText={(subtitle) => setStep(at, { subtitle })} />
              <Questions list={step.fields} onChange={(fields) => setStep(at, { fields })} types />
              <View className="mt-3 flex-row gap-2">
                <Button className="flex-1" title="Move up" tone="quiet" disabled={at === 0} onPress={() => set({ steps: move(steps, at, -1) })} />
                <Button className="flex-1" title="Move down" tone="quiet" disabled={at === steps.length - 1} onPress={() => set({ steps: move(steps, at, 1) })} />
                <Button className="flex-1" title="Remove" tone="quiet" onPress={() => set({ steps: steps.filter((_, i) => i !== at) })} />
              </View>
            </Card>
          ))}
          {kind === 'survey' && (
            <Button title="Add a step" tone="quiet" onPress={() => set({ steps: [...steps, { id: `step_${Date.now().toString(36)}`, title: `Step ${steps.length + 1}`, fields: [] }] })} />
          )}
          <Button className="mt-6" title={draft ? 'Save changes' : 'Saved'} busy={busy} disabled={!draft || !now.name.trim()} onPress={() => void save({ name: now.name.trim(), content: now.content })} />
        </>
      )}
    </Screen>
  )
}

function Questions({ list, onChange, types }: { list: Question[]; onChange: (next: Question[]) => void; types: boolean }) {
  const put = (at: number, next: Question) => onChange(list.map((q, i) => (i === at ? next : q)))
  return (
    <>
      {list.map((q, at) => (
        <View key={at} className="mb-3 rounded-xl border border-slate-200 bg-panel p-3">
          <Field label={`Question ${at + 1}`} value={q.label ?? ''} onChangeText={(label) => put(at, relabel(q, label))} />
          {types && <Choices options={FIELD_TYPES} value={q.type ?? 'text'} onChange={(type) => put(at, retype(q, type))} />}
          {types && q.type === 'select' && <Choice options={q.options ?? []} onChange={(options) => put(at, { ...q, options })} />}
          <View className="flex-row items-center">
            <Switch accessibilityLabel="Must be answered" value={!!q.required} trackColor={{ true: COLORS.brand[600] }} onValueChange={(required) => put(at, { ...q, required })} />
            <Text className="ml-2 flex-1 text-sm text-slate-600">Must be answered</Text>
            <Button title="Remove" tone="quiet" onPress={() => onChange(list.filter((_, i) => i !== at))} />
          </View>
        </View>
      ))}
      <Button title="Add a question" tone="quiet" onPress={() => onChange(addQuestion(list))} />
    </>
  )
}

/** The choices in a dropdown. What is typed stays as typed, so a comma can be added. */
function Choice({ options, onChange }: { options: string[]; onChange: (options: string[]) => void }) {
  const [text, setText] = useState(options.join(', '))
  return (
    <Field
      label="Choices, with commas between"
      value={text}
      onChangeText={(next) => { setText(next); onChange(next.split(',').map((o) => o.trim()).filter(Boolean)) }}
    />
  )
}

function Replies({ asked, list }: { asked: Question[]; list: Reply[] }) {
  const router = useRouter()
  const [all, setAll] = useState(false)
  return (
    <>
      <Heading>{replies(list.length)}</Heading>
      {!list.length && <Text className="mb-2 text-sm text-slate-500">When someone fills this in, their answers land here.</Text>}
      {(all ? list : list.slice(0, 5)).map((reply) => (
        <Card key={reply.id}>
          <Text className="mb-2 text-xs text-slate-500">{sinceText(reply.created_at)}</Text>
          {answers(asked, reply.values).map((a) => (
            <Text key={a.label} selectable className="mb-1 text-sm text-ink"><Text className="text-slate-500">{a.label}: </Text>{a.value}</Text>
          ))}
          {!!reply.contact_id && <Button className="mt-2" title="Open contact" tone="quiet" onPress={() => router.push(`/contact/${reply.contact_id}`)} />}
        </Card>
      ))}
      {!all && list.length > 5 && <Button title={`Show all ${list.length}`} tone="quiet" onPress={() => setAll(true)} />}
    </>
  )
}

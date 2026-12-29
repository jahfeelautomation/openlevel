import * as Clipboard from 'expo-clipboard'
import { useState } from 'react'
import { Share, View } from 'react-native'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api, BASE_URL } from '@/lib/api'
import { sinceText } from '@/lib/format'
import { linkTotals, prettyUrl, type TriggerLink } from '@/lib/sections'

interface Click { id: string; clicked_at: string; contact_id: string | null; contact_name: string | null }
interface Draft { id: string | null; name: string; slug: string; destination: string }
const clicked = (n: number) => `${n} ${n === 1 ? 'click' : 'clicks'}`

/** Short links that record who opened them (src/features/trigger-links). */
export default function TriggerLinksScreen() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<TriggerLink[]>(async () => (await api.get(loc, 'trigger-links')).links, [loc])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [clicks, setClicks] = useState<Click[] | null>(null)
  const [copied, setCopied] = useState(false)
  const { busy, problem, act, clear } = useAct()
  const set = (change: Partial<Draft>) => setDraft((d) => d && { ...d, ...change })
  const totals = linkTotals(on.data ?? [])
  const saved = on.data?.find((l) => l.id === draft?.id)
  const url = saved ? `${BASE_URL}${saved.link}` : ''
  const ready = !!draft?.name.trim() && /^https?:\/\/\S+$/i.test(draft.destination.trim()) && (!draft.id || !!draft.slug.trim())

  const open = async (link: TriggerLink) => {
    clear()
    setCopied(false)
    setClicks(null)
    setDraft({ id: link.id, name: link.name, slug: link.slug, destination: link.destination_url })
    await act(async () => setClicks((await api.get(loc, `trigger-links/${link.id}`)).clicks))
  }
  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setDraft(null)
    await on.reload()
  }
  const save = () => {
    if (!draft) return
    const body = { name: draft.name.trim(), destinationUrl: draft.destination.trim(), ...(draft.slug.trim() ? { slug: draft.slug.trim() } : {}) }
    void finish(() => (draft.id ? api.change(loc, 'PATCH', `trigger-links/${draft.id}`, body) : api.change(loc, 'POST', 'trigger-links', body)))
  }
  const remove = () =>
    popUp('Delete this link?', 'Anyone who has it will no longer be taken anywhere, and its clicks are removed.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', `trigger-links/${draft?.id}`)) },
    ])

  return (
    <Screen top title="Trigger Links" on={on}>
      <Text className="mb-3 text-xs text-slate-500">
        Links that show you who opened them. {totals.links} {totals.links === 1 ? 'link' : 'links'}, {clicked(totals.clicks)}
        {totals.lastClickedAt ? `, last opened ${sinceText(totals.lastClickedAt)}` : ''}.
      </Text>
      <Button title="New link" className="mb-4" onPress={() => { clear(); setClicks(null); setDraft({ id: null, name: '', slug: '', destination: '' }) }} />
      {on.data?.length === 0 && <Empty icon={icons.stats} text="No links yet. Make one and put it in a text or email." />}
      {on.data?.map((link) => (
        <Row key={link.id} title={link.name} detail={prettyUrl(link.destination_url)} right={<Text className="text-sm text-slate-500">{clicked(link.clicks)}</Text>} onPress={() => void open(link)} />
      ))}
      <Sheet open={!!draft} title={draft?.id ? 'Edit link' : 'New link'} onClose={() => setDraft(null)}>
        {draft && (
          <>
            {saved && (
              <View className="mb-4">
                <Text selectable className="mb-3 text-sm text-slate-600">{url}</Text>
                <Button title="Share it" onPress={() => void Share.share({ message: url })} />
                <Button title={copied ? 'Copied' : 'Copy link'} tone="quiet" className="mt-2" onPress={() => void Clipboard.setStringAsync(url).then(setCopied)} />
              </View>
            )}
            <Field label="Name" value={draft.name} onChangeText={(name) => set({ name })} placeholder="Cash offer page" />
            <Field label="Where it goes" value={draft.destination} onChangeText={(destination) => set({ destination })} placeholder="https://" keyboardType="url" autoCapitalize="none" autoCorrect={false} />
            <Field label={draft.id ? 'Short name in the link' : 'Short name in the link (optional)'} value={draft.slug} onChangeText={(slug) => set({ slug })} autoCapitalize="none" autoCorrect={false} />
            <Problem text={problem} />
            <Button title={draft.id ? 'Save changes' : 'Create link'} busy={busy} disabled={!ready} onPress={save} />
            {draft.id && <Button title="Delete link" tone="quiet" className="mt-2" disabled={busy} onPress={remove} />}
            {clicks && <Heading>Recent opens</Heading>}
            {clicks?.length === 0 && <Text className="text-sm text-slate-500">Nobody has opened it yet.</Text>}
            {clicks?.map((c) => <Row key={c.id} title={c.contact_name ?? 'Someone not in your contacts'} detail={sinceText(c.clicked_at)} />)}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

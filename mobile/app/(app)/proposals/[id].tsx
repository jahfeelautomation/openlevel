import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { popUp } from '@/components/ask'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Card, Field, Heading, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api, BASE_URL } from '@/lib/api'
import { money } from '@/lib/format'
import { addUp, type LineDraft, lineDrafts, linesToSave, type ProposalContent, proposalStatus, sendBlock, total } from '@/lib/selling'

interface Proposal { id: string; title: string; slug: string; status: string; contact_id: string | null; content: ProposalContent; signer_name: string | null; signed_at: string | null }
interface Draft { title: string; intro: string; terms: string; lines: LineDraft[] }
const open = (p: Proposal): Draft => ({ title: p.title, intro: p.content.intro ?? '', terms: p.content.terms ?? '', lines: lineDrafts(p.content) })

const WHERE: Record<string, string> = {
  draft: 'Not sent yet. Send it to turn on a link they can sign.',
  sent: 'Waiting for them to open it.',
  viewed: 'They have opened it. Waiting for them to sign.',
  declined: 'They declined this proposal.',
}

/** Write a proposal, send it, and see it signed. Its terms lock once it is sent (ProposalEditor.tsx). */
export default function ProposalScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const loc = useSession().location?.id ?? ''
  const path = `proposals/${id}`
  const on = useLoad<Proposal>(async () => (await api.get(loc, path)).proposal, [loc, path])
  const [draft, setDraft] = useState<Draft | null>(null)
  const { busy, problem, act } = useAct()
  const p = on.data
  const now = draft ?? (p ? open(p) : null)
  const editing = p?.status === 'draft'
  const lines = now ? linesToSave(now.lines) : null
  const block = sendBlock(!!draft, now?.lines.length ?? 0)
  const set = (change: Partial<Draft>) => now && setDraft({ ...now, ...change })
  const setLine = (at: number, change: Partial<LineDraft>) => now && set({ lines: now.lines.map((l, i) => (i === at ? { ...l, ...change } : l)) })

  const save = async () => {
    if (!p || !now || !lines) return
    const content = { ...p.content, intro: now.intro, terms: now.terms, line_items: lines }
    if (!(await act(() => api.change(loc, 'PATCH', path, { title: now.title.trim(), content })))) return
    await on.reload()
    setDraft(null)
  }
  const send = async () => {
    if (await act(() => api.change(loc, 'POST', `${path}/send`))) await on.reload()
  }
  const askToSend = () =>
    popUp('Turn on the signing link?', 'You can no longer change this proposal after this. OpenLevel does not text or email it for you: you share the link.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Turn it on', onPress: () => void send() },
    ])

  return (
    <Screen title={p?.title ?? 'Proposal'} on={on}>
      {p && now && (
        <>
          <Card>
            <Text className="text-base font-bold text-ink">{proposalStatus(p.status)}</Text>
            <Text className="mb-3 text-xs text-slate-500">
              {p.status === 'signed'
                ? `Signed by ${p.signer_name ?? 'the recipient'}${p.signed_at ? ` on ${new Date(p.signed_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}` : ''}.`
                : WHERE[p.status]}
            </Text>
            {editing ? (
              <>
                <Button title="Send proposal" busy={busy} disabled={!!block} onPress={askToSend} />
                {!!block && <Text className="mt-2 text-xs text-slate-500">{block}</Text>}
              </>
            ) : (
              <ShareLink url={`${BASE_URL}/api/public/proposals/${loc}/${p.slug}`} />
            )}
            {!!p.contact_id && <Button className="mt-2" title="Open contact" tone="quiet" onPress={() => router.push(`/contact/${p.contact_id}`)} />}
          </Card>
          {editing ? (
            <>
              <Field label="Title" value={now.title} onChangeText={(title) => set({ title })} />
              <Field label="Opening words" value={now.intro} onChangeText={(intro) => set({ intro })} multiline />
              <Heading>What it costs</Heading>
              {now.lines.map((line, at) => (
                <Card key={at}>
                  <Field label={`Line ${at + 1}`} value={line.description} onChangeText={(description) => setLine(at, { description })} />
                  <View className="flex-row gap-3">
                    <View className="w-24"><Field label="How many" value={line.quantity} onChangeText={(quantity) => setLine(at, { quantity })} keyboardType="decimal-pad" /></View>
                    <View className="flex-1"><Field label="Price each ($)" value={line.price} onChangeText={(price) => setLine(at, { price })} keyboardType="decimal-pad" placeholder="0" /></View>
                  </View>
                  <Button title="Remove line" tone="quiet" onPress={() => set({ lines: now.lines.filter((_, i) => i !== at) })} />
                </Card>
              ))}
              <Button title="Add a line" tone="quiet" onPress={() => set({ lines: [...now.lines, { description: '', quantity: '1', price: '' }] })} />
              <Total cents={lines && addUp(lines)} />
              <Field label="Terms" value={now.terms} onChangeText={(terms) => set({ terms })} multiline />
              <Problem text={problem} />
              <Button title={draft ? 'Save changes' : 'Saved'} busy={busy} disabled={!draft || !lines || !now.title.trim()} onPress={() => void save()} />
            </>
          ) : (
            <Card>
              {!!p.content.intro && <Text className="mb-3 text-sm text-ink">{p.content.intro}</Text>}
              {(linesToSave(lineDrafts(p.content)) ?? []).map((line, at) => (
                <View key={at} className="flex-row border-t border-slate-200 py-3">
                  <Text className="flex-1 pr-3 text-sm text-ink">{line.description}{line.quantity === 1 ? '' : ` × ${line.quantity}`}</Text>
                  <Text className="text-sm font-bold text-ink">{money(line.quantity * line.unit_amount)}</Text>
                </View>
              ))}
              <Total cents={total(p.content)} />
              {!!p.content.terms && <Text className="text-xs text-slate-500">{p.content.terms}</Text>}
            </Card>
          )}
        </>
      )}
    </Screen>
  )
}

function Total({ cents }: { cents: number | null }) {
  return (
    <View className="my-4 flex-row items-center justify-between border-t border-slate-200 pt-3">
      <Text className="text-sm font-bold text-ink">Total</Text>
      <Text className={cents === null ? 'text-sm text-rose-600' : 'text-lg font-bold text-ink'}>{cents === null ? 'Check the prices' : money(cents)}</Text>
    </View>
  )
}

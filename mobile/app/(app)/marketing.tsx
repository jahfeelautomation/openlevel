import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Card, Choices, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { audienceBody, audienceName, audiences, type Campaign, describeDelivery, type List, sendWarning } from '@/lib/campaigns'
import { MERGE_FIELDS } from '@/lib/sections'

type Channel = 'sms' | 'email'
interface Person { id: string; tags: string[] }
interface Recipient { id: string; status: string; address: string | null; detail: string | null }

const CHANNELS = [{ id: 'sms' as const, label: 'SMS' }, { id: 'email' as const, label: 'Email' }]
const STATUS: Record<string, string> = { draft: 'Draft', sending: 'Sending', sent: 'Sent' }
const blank = { name: '', channel: 'sms' as Channel, subject: '', body: '', audience: 'all' }

/** Texts and emails to many contacts at once (src/features/marketing/MarketingPage.tsx). */
export default function MarketingScreen() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad(async () => {
    const [saved, people, lists] = await Promise.all([
      api.get(loc, 'campaigns'),
      api.get(loc, 'contacts'),
      api.get(loc, 'contact-lists').catch(() => ({ lists: [] })),
    ])
    return { campaigns: saved.campaigns as Campaign[], people: people.contacts as Person[], lists: lists.lists as List[] }
  }, [loc])
  const [draft, setDraft] = useState<typeof blank | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const { campaigns = [], people = [], lists = [] } = on.data ?? {}
  const open = campaigns.find((c) => c.id === openId)
  const options = audiences(people, lists)
  const chosen = options.find((o) => o.id === draft?.audience)
  const sent = campaigns.filter((c) => c.status === 'sent')

  const sending = campaigns.some((c) => c.status === 'sending')
  const { reload } = on
  useEffect(() => {
    if (!sending) return
    const timer = setInterval(() => void reload(), 5000)
    return () => clearInterval(timer)
  }, [sending, reload])

  const save = async () => {
    if (!draft || !chosen?.count) return
    const ok = await act(() =>
      api.change(loc, 'POST', 'campaigns', {
        name: draft.name.trim(),
        channel: draft.channel,
        subject: draft.channel === 'email' ? draft.subject.trim() || null : null,
        body: draft.body.trim(),
        ...audienceBody(draft.audience),
      }),
    )
    if (!ok) return
    setDraft(null)
    await on.reload()
  }
  const send = async (id: string, how: 'send' | 'continue') => {
    setResult(null)
    await act(async () => setResult(describeDelivery((await api.change(loc, 'POST', `campaigns/${id}/${how}`)).delivery)))
    // What is saved is what counts, so show it even after an error.
    await on.reload()
  }
  const askToSend = (c: Campaign, how: 'send' | 'continue') =>
    popUp(how === 'send' ? `Send ${c.name}?` : `Continue ${c.name}?`, how === 'send' ? sendWarning(c, people, lists) : 'This sends to the people who have not had it yet.', [
      { text: 'Cancel', style: 'cancel' },
      { text: how === 'send' ? 'Send now' : 'Continue', onPress: () => void send(c.id, how) },
    ])

  return (
    <Screen top title="Marketing" on={on}>
      <Text className="mb-3 text-xs text-slate-500">
        SMS and email campaigns to your contacts. {campaigns.length} {campaigns.length === 1 ? 'campaign' : 'campaigns'}, {sent.length} sent,{' '}
        {sent.reduce((n, c) => n + c.sent_count, 0)} messages.
      </Text>
      <Button title="New campaign" className="mb-4" onPress={() => { clear(); setDraft(blank) }} />
      {on.data && !campaigns.length && <Empty icon={icons.message} text="No campaigns yet. Write one and it stays a draft until you send it." />}
      {campaigns.map((c) => (
        <Row
          key={c.id}
          icon={c.channel === 'email' ? icons.email : icons.message}
          title={c.name}
          detail={`${audienceName(c, lists)}${c.status === 'draft' ? '' : ` · ${describeDelivery(c.delivery) || 'nothing sent'}`}`}
          right={<Text className="text-xs font-bold text-slate-500">{STATUS[c.status] ?? c.status}</Text>}
          onPress={() => { clear(); setResult(null); setOpenId(c.id) }}
        />
      ))}

      <Sheet open={!!open} title={open?.name ?? ''} onClose={() => setOpenId(null)}>
        {open && (
          <>
            <Card>
              {!!open.subject && <Text className="mb-1 text-sm font-bold text-ink">{open.subject}</Text>}
              <Text selectable className="text-sm text-ink">{open.body}</Text>
            </Card>
            <Text className="mb-3 text-sm text-slate-600">
              {STATUS[open.status] ?? open.status}. {audienceName(open, lists)}. {describeDelivery(open.delivery)}
            </Text>
            {!!result && <Text className="mb-3 text-sm font-bold text-ink">Results: {result}.</Text>}
            <Problem text={problem} />
            {open.status === 'draft' && <Button title="Send" busy={busy} onPress={() => askToSend(open, 'send')} />}
            {open.can_continue && <Button title="Continue sending" busy={busy} onPress={() => askToSend(open, 'continue')} />}
            <Missed key={open.id} loc={loc} campaign={open} />
          </>
        )}
      </Sheet>

      <Sheet open={!!draft} title="New campaign" onClose={() => setDraft(null)}>
        {draft && (
          <>
            <Field label="Campaign name" value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} />
            <Choices options={CHANNELS} value={draft.channel} onChange={(channel) => setDraft({ ...draft, channel })} />
            {draft.channel === 'email' && <Field label="Subject" value={draft.subject} onChangeText={(subject) => setDraft({ ...draft, subject })} />}
            <Field label="Message" value={draft.body} onChangeText={(body) => setDraft({ ...draft, body })} multiline placeholder="Hi {{first_name}}," />
            <Choices
              options={MERGE_FIELDS.map((f) => ({ id: f.token, label: f.label }))}
              value={null}
              onChange={(token) => setDraft({ ...draft, body: draft.body ? `${draft.body} ${token}` : token })}
            />
            <Text className="mb-2 text-sm text-slate-600">Who gets it</Text>
            <Choices options={options} value={draft.audience} onChange={(audience) => setDraft({ ...draft, audience })} />
            <Text className="mb-4 text-xs text-slate-500">Saving sends nothing. You check it and press Send after.</Text>
            <Problem text={problem} />
            <Button title="Save draft" busy={busy} disabled={!draft.name.trim() || !draft.body.trim() || !chosen?.count} onPress={() => void save()} />
          </>
        )}
      </Sheet>
    </Screen>
  )
}

/** The people a campaign did not reach, and why. */
function Missed({ loc, campaign }: { loc: string; campaign: Campaign }) {
  const { skipped, failed, uncertain } = campaign.delivery
  const [rows, setRows] = useState<Recipient[] | null>(null)
  const { busy, problem, act } = useAct()
  if (!(skipped + failed + uncertain)) return null
  const show = () => act(async () => {
    const found = (await api.get(loc, `campaigns/${campaign.id}`)).recipients as Recipient[]
    setRows(found.filter((r) => ['skipped', 'failed', 'uncertain'].includes(r.status)))
  })
  return (
    <View className="mt-3">
      <Problem text={problem} />
      {!rows && <Button title="Who did not get it" tone="quiet" busy={busy} onPress={() => void show()} />}
      {rows?.map((r) => <Row key={r.id} title={r.address || 'No number or email'} detail={r.detail || (r.status === 'uncertain' ? 'Not confirmed' : r.status)} />)}
    </View>
  )
}

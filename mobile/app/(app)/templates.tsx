import { useState } from 'react'
import { View } from 'react-native'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Choices, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { MERGE_FIELDS, renderTemplate, SAMPLE_CONTACT } from '@/lib/sections'

type Channel = 'email' | 'sms'
interface Template { id: string; name: string; channel: string; subject: string | null; body: string }
interface Draft { id: string | null; name: string; channel: Channel; subject: string; body: string }

const CHANNELS = [{ id: 'email' as const, label: 'Email' }, { id: 'sms' as const, label: 'SMS' }]
const blank: Draft = { id: null, name: '', channel: 'email', subject: '', body: '' }

/** Messages saved to use again (src/features/templates/TemplatesPage.tsx). */
export default function TemplatesScreen() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad(async () => {
    const [saved, custom] = await Promise.all([api.get(loc, 'templates'), api.get(loc, 'custom-values')])
    const values = Object.fromEntries((custom.values as { key: string; value: string }[]).map((v) => [v.key, v.value]))
    return { templates: saved.templates as Template[], values }
  }, [loc])
  const [show, setShow] = useState<'all' | Channel>('all')
  const [draft, setDraft] = useState<Draft | null>(null)
  const { busy, problem, act, clear } = useAct()
  const set = (change: Partial<Draft>) => setDraft((d) => d && { ...d, ...change })
  const list = on.data?.templates.filter((t) => show === 'all' || t.channel === show) ?? []
  const ready = !!draft?.name.trim() && !!draft.body.trim()
  const preview = draft ? renderTemplate(draft.body, SAMPLE_CONTACT, on.data?.values) : ''

  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setDraft(null)
    await on.reload()
  }
  const save = () => {
    if (!draft) return
    const body = { name: draft.name.trim(), channel: draft.channel, subject: draft.channel === 'email' ? draft.subject.trim() || null : null, body: draft.body }
    void finish(() => (draft.id ? api.change(loc, 'PATCH', `templates/${draft.id}`, body) : api.change(loc, 'POST', 'templates', body)))
  }
  const remove = () =>
    popUp('Delete this template?', draft?.name, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', `templates/${draft?.id}`)) },
    ])
  const edit = (d: Draft) => { clear(); setDraft(d) }

  return (
    <Screen top title="Templates" on={on}>
      <Text className="mb-3 text-xs text-slate-500">Reusable email and SMS messages that fill in the customer's name.</Text>
      <Button title="New template" className="mb-4" onPress={() => edit(blank)} />
      <Choices options={[{ id: 'all' as const, label: 'All' }, ...CHANNELS]} value={show} onChange={setShow} />
      {on.data && !list.length && (
        <Empty icon={icons.message} text={on.data.templates.length ? 'None in this channel.' : 'No templates yet. Create a message you can use again.'} />
      )}
      {list.map((t) => (
        <Row
          key={t.id}
          icon={t.channel === 'sms' ? icons.message : icons.email}
          title={t.name}
          detail={t.subject || t.body}
          onPress={() => edit({ id: t.id, name: t.name, channel: t.channel === 'sms' ? 'sms' : 'email', subject: t.subject ?? '', body: t.body })}
        />
      ))}
      <Sheet open={!!draft} title={draft?.id ? 'Edit template' : 'New template'} onClose={() => setDraft(null)}>
        {draft && (
          <>
            <Field label="Template name" value={draft.name} onChangeText={(name) => set({ name })} placeholder="Welcome, new lead" />
            <Choices options={CHANNELS} value={draft.channel} onChange={(channel) => set({ channel })} />
            {draft.channel === 'email' && <Field label="Subject" value={draft.subject} onChangeText={(subject) => set({ subject })} />}
            <Field label="Message" value={draft.body} onChangeText={(body) => set({ body })} multiline placeholder="Hi {{first_name}}," />
            <Text className="mb-2 text-xs text-slate-500">Add to the message:</Text>
            <Choices
              options={MERGE_FIELDS.map((f) => ({ id: f.token, label: f.label }))}
              value={null}
              onChange={(token) => set({ body: `${draft.body}${draft.body && !/\s$/.test(draft.body) ? ' ' : ''}${token}` })}
            />
            <View className="mb-4 rounded-xl bg-panel px-3 py-2">
              <Text className="text-xs font-bold text-slate-500">Preview</Text>
              <Text className="mt-0.5 text-sm text-ink">{preview || 'Your message will appear here.'}</Text>
            </View>
            <Problem text={problem} />
            <Button title={draft.id ? 'Save changes' : 'Create template'} busy={busy} disabled={!ready} onPress={save} />
            {draft.id && <Button title="Delete template" tone="quiet" className="mt-2" disabled={busy} onPress={remove} />}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

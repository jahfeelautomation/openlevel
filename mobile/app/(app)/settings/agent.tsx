import { View } from 'react-native'
import { popUp } from '@/components/ask'
import { SaveBar, useSettings } from '@/components/business-settings'
import { Text } from '@/components/text'
import { Toggle } from '@/components/toggle'
import { Card, Field, Heading, Row, Screen } from '@/components/ui'

type Mode = 'approve-first' | 'autonomous'
interface Form { replyMode: Mode; enabled: boolean; persona: string; instructions: string; facts: string }
interface Answer { replyMode: Mode; agent: { enabled?: boolean; persona?: string; instructions?: string; facts?: string[] } }

const toForm = ({ replyMode, agent }: Answer): Form => ({
  replyMode, enabled: agent.enabled === true, persona: agent.persona ?? '', instructions: agent.instructions ?? '', facts: (agent.facts ?? []).join('\n'),
})

/** How the AI answers customers (src/features/settings/AgentSettingsPage.tsx). */
export default function AgentSettings() {
  const page = useSettings<Form>('agent', { read: toForm })
  const { value: form, edit } = page
  const save = () =>
    void page.save(({ facts, ...rest }) => ({ ...rest, ...(facts === undefined ? {} : { facts: facts.split('\n').map((f) => f.trim()).filter(Boolean) }) }))
  const byItself = () =>
    popUp('Let it reply by itself?', 'The AI will answer customers, book appointments and add tags without anyone checking first. It never takes payments.', [
      { text: 'Keep approving', style: 'cancel' },
      { text: 'Let it reply', onPress: () => edit({ replyMode: 'autonomous' }) },
    ])

  return (
    <Screen title="AI Agent" on={page.on}>
      {form && (
        <>
          <Card>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-3">
                <Text className="text-base font-bold text-ink">Turn the agent on</Text>
                <Text className="text-sm text-slate-600">It works on every new message that comes in.</Text>
              </View>
              <Toggle label="Agent enabled" value={form.enabled} onChange={(enabled) => edit({ enabled })} />
            </View>
          </Card>
          <Heading>How it replies</Heading>
          <Row
            title="Approve first"
            detail="Recommended. It writes a draft and you send it. It cannot do anything by itself."
            ticked={form.replyMode === 'approve-first'}
            onPress={() => edit({ replyMode: 'approve-first' })}
          />
          <Row
            title="By itself"
            detail="It answers customers, books open times they agree to, and adds tags. It has no access to payments."
            ticked={form.replyMode === 'autonomous'}
            onPress={() => form.replyMode !== 'autonomous' && byItself()}
          />
          <Heading>What it knows</Heading>
          <Field label="Who it is" value={form.persona} onChangeText={(persona) => edit({ persona })} multiline maxLength={4000} placeholder="You are Ada, the friendly front desk for Bright Smiles Dental." />
          <Field label="Rules to follow" value={form.instructions} onChangeText={(instructions) => edit({ instructions })} multiline maxLength={8000} placeholder="Always offer a free estimate. Never quote a price." />
          <Field label="Facts, one on each line" value={form.facts} onChangeText={(facts) => edit({ facts })} multiline placeholder="We are open Monday to Friday, 9am to 5pm." />
          <SaveBar page={page} onSave={save} />
        </>
      )}
    </Screen>
  )
}

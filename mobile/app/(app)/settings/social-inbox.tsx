import * as WebBrowser from 'expo-web-browser'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { Text } from '@/components/text'
import { Toggle } from '@/components/toggle'
import { Button, Card, Heading, Problem, Row, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'

interface Status {
  on: boolean
  configured: boolean
  connection: { page_name: string | null; ig_username: string | null; state: 'ok' | 'broken'; problem: 'signin' | 'permission' | 'not_signed_up' | 'token' | null; last_event_at: string | null } | null
  choices: { page_id: string; page_name: string | null; ig_username: string | null }[]
}
const WRONG = {
  signin: 'Facebook ended the sign-in. Connect again.',
  permission: 'Facebook is missing a permission. Connect again and allow everything it asks for.',
  not_signed_up: 'Facebook is not sending messages here yet. Press Check now.',
  token: 'The saved Facebook sign-in cannot be read. Connect again.',
}

/** Instagram and Messenger messages in Conversations (workflows/social-inbox/CONTEXT.md). */
export default function SocialInboxSettings() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Status>(() => api.get(loc, 'social-inbox'), [loc])
  const { busy, problem, act } = useAct()
  const s = on.data
  const change = (method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object) =>
    act(async () => on.setData(await api.change(loc, method, `social-inbox${path}`, body)))
  const connect = () =>
    act(async () => {
      const { url } = await api.change(loc, 'POST', 'social-inbox/connect')
      await WebBrowser.openBrowserAsync(url)
      await on.reload()
    })
  const disconnect = () =>
    popUp('Disconnect Facebook?', 'New Instagram and Messenger messages stop arriving. The ones you have stay.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => void change('DELETE', '') },
    ])

  return (
    <Screen title="Instagram & Messenger" on={on}>
      {s && (
        <>
          <Text className="mb-3 text-sm text-slate-600">Read and answer Instagram and Messenger messages in Conversations.</Text>
          <Problem text={problem} />
          <Card>
            <Text className="text-base font-bold text-ink">{s.connection?.page_name ?? (s.connection ? 'Facebook Page' : 'Not connected')}</Text>
            {!!s.connection?.ig_username && <Text className="text-sm text-slate-600">Instagram: @{s.connection.ig_username}</Text>}
            {s.connection && (
              <Text className={`mt-1 text-sm font-bold ${s.connection.state === 'ok' ? 'text-emerald-700' : 'text-amber-700'}`}>
                {s.connection.state === 'ok' ? 'Working' : (s.connection.problem && WRONG[s.connection.problem]) || 'Something is wrong. Press Check now.'}
              </Text>
            )}
            {!!s.connection?.last_event_at && <Text className="text-xs text-slate-500">Last message {ago(s.connection.last_event_at)}</Text>}
            {!s.configured && <Text className="mt-1 text-sm text-slate-600">Facebook is not set up on this server yet.</Text>}
            <View className="mt-3 gap-2">
              {s.connection && <Button title="Check now" tone="quiet" busy={busy} onPress={() => void change('POST', '/check')} />}
              <Button title={s.connection ? 'Connect again' : 'Connect Facebook'} tone={s.connection ? 'quiet' : 'main'} busy={busy} disabled={!s.configured} onPress={() => void connect()} />
              {s.connection && <Button title="Disconnect" tone="quiet" disabled={busy} onPress={disconnect} />}
            </View>
          </Card>
          {s.choices.length > 0 && (
            <>
              <Heading>Pick the Page to connect</Heading>
              {s.choices.map((p) => (
                <Row key={p.page_id} title={p.page_name ?? 'Page'} detail={p.ig_username ? `Instagram: @${p.ig_username}` : 'No Instagram account'} onPress={() => void change('POST', '/choose', { pageId: p.page_id })} />
              ))}
            </>
          )}
          <Card>
            <View className="flex-row items-center justify-between">
              <Text className="flex-1 pr-3 text-base font-bold text-ink">Show these messages in Conversations</Text>
              <Toggle label="Show these messages in Conversations" value={s.on} disabled={busy || (!s.on && !s.connection)} onChange={(next) => void change('PUT', '/switch', { on: next })} />
            </View>
          </Card>
        </>
      )}
    </Screen>
  )
}

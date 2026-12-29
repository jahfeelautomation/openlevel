import * as Clipboard from 'expo-clipboard'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { useEffect, useState } from 'react'
import { Linking, Platform, View } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { Button, Card, errorText, Icon, Problem, Screen, useLoad } from '@/components/ui'
import { canGetAlerts, checkAlerts, sentText, type PhoneState } from '@/lib/alert-check'
import { api } from '@/lib/api'
import { registerForPushNotificationsAsync } from '@/lib/push'
import { GREEN, WARN } from '@/lib/colors'

async function look(): Promise<PhoneState & { token: string | null }> {
  let token: string | null = null
  const web = Platform.OS === 'web'
  // Signing the phone up again repairs a dropped one, so checking is also the fix.
  if (!web) {
    token = await registerForPushNotificationsAsync().catch(() => null)
    if (token) await api.registerPushToken(token).catch(() => (token = null))
  }
  const online = await api.getAlertSettings().then(() => true, () => false)
  const allowed = web ? null : await Notifications.getPermissionsAsync()
  const channels = Platform.OS === 'android' ? await Notifications.getNotificationChannelsAsync() : []
  return {
    realPhone: canGetAlerts(Platform.OS, Device.isDevice),
    online,
    allowed: !!allowed?.granted,
    sound: allowed?.ios ? allowed.ios.allowsSound !== false : true,
    mutedKinds: channels
      .filter((channel) => channel.importance === Notifications.AndroidImportance.NONE)
      .map((channel) => channel.name ?? channel.id),
    registered: !!token,
    token,
  }
}

export default function AlertCheck() {
  const on = useLoad(look, [])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [arrived, setArrived] = useState<'waiting' | 'yes' | 'no' | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (Platform.OS === 'web') return
    const heard = Notifications.addNotificationReceivedListener((alert) => {
      if (alert.request.content.data?.kind === 'test') setArrived('yes')
    })
    return () => heard.remove()
  }, [])
  // The test normally lands in seconds, so ask once it is clearly late.
  useEffect(() => {
    if (arrived !== 'waiting') return
    const late = setTimeout(() => setArrived('no'), 20_000)
    return () => clearTimeout(late)
  }, [arrived])

  const lines = on.data ? checkAlerts(on.data) : []
  const failed = lines.filter((line) => !line.ok)

  const send = async () => {
    setBusy(true)
    setArrived(null)
    try {
      const sent = await api.testAlert(on.data?.token)
      setResult(sentText(sent))
      if (sent.sent > 0 && !sent.problem) setArrived((now) => now ?? 'waiting')
    } catch (e) {
      setResult(errorText(e))
    }
    setBusy(false)
  }
  const copy = async () => {
    await Clipboard.setStringAsync(
      [
        `OpenLevel ${Constants.expoConfig?.version ?? ''} on ${Device.modelName ?? Platform.OS}, ${Platform.OS} ${Device.osVersion ?? ''}`,
        ...lines.map((line) => `${line.ok ? 'OK' : 'PROBLEM'}: ${line.label}${line.ok ? '' : `. ${line.fix}`}`),
        `Test alert: ${result ?? 'not sent'}${arrived ? ` Arrived: ${arrived}.` : ''}`,
      ].join('\n'),
    )
    setCopied(true)
  }

  return (
    <Screen title="Check my alerts" on={on}>
      <Text className="text-ink text-xl font-bold mb-3">
        {failed.length ? 'Something is in the way' : 'This phone is ready for alerts'}
      </Text>
      <Card>
        {lines.map((line) => (
          <View key={line.label} className="flex-row py-2">
            <Icon name={line.ok ? icons.task : icons.problem} color={line.ok ? GREEN : WARN} />
            <View className="flex-1 ml-3">
              <Text className="text-ink text-base">{line.label}</Text>
              {!line.ok && <Text className="text-slate-600 text-sm mt-1">{line.fix}</Text>}
            </View>
          </View>
        ))}
      </Card>
      {failed.some((line) => line.settings) && (
        <Button title="Open phone settings" onPress={() => Linking.openSettings()} className="mb-3" />
      )}
      <Button
        title="Check again"
        tone="quiet"
        busy={on.refreshing}
        onPress={() => {
          setCopied(false)
          void on.refresh()
        }}
        className="mb-3"
      />
      <Button
        title={result ? 'Send another test' : 'Send a test alert'}
        tone={failed.length ? 'quiet' : 'main'}
        busy={busy}
        onPress={send}
        className="mb-3"
      />
      {arrived === 'yes' ? (
        <Text className="text-brand-500 text-base my-2">The test arrived. Alerts are working.</Text>
      ) : arrived === 'no' ? (
        <Problem text="The test was sent but has not shown up. Check that the phone is not in Focus or Do Not Disturb, then send another." />
      ) : (
        !!result && <Text className="text-slate-600 text-base my-2">{result}</Text>
      )}
      <Button title={copied ? 'Copied' : 'Copy this report'} tone="quiet" onPress={copy} />
    </Screen>
  )
}

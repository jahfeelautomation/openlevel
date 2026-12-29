import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Platform } from 'react-native'
import { Text } from '@/components/text'
import { Toggle } from '@/components/toggle'
import { icons } from '@/components/icons'
import { Button, Card, Heading, Icon, Problem, Row, Screen } from '@/components/ui'
import { useAppLock } from '@/lib/lock-context'
import { useSession } from '@/app/ctx'

/** The same pages, in the same order, as the website (src/features/settings/SettingsLayout.tsx). */
const BUSINESS = [
  { title: 'AI Agent', detail: 'How the assistant replies and acts', icon: icons.draft, path: '/settings/agent' },
  { title: 'Payments', detail: 'Connect Stripe or Square', icon: icons.money, path: '/settings/payments' },
  { title: 'Email & SMS', detail: 'Connect Brevo or Twilio', icon: icons.email, path: '/settings/sending' },
  { title: 'Social', detail: 'Connect pages and profiles', icon: icons.star, path: '/settings/social' },
  { title: 'Instagram & Messenger', detail: 'Messages in Conversations', icon: icons.message, path: '/settings/social-inbox' },
  { title: 'Voice', detail: 'Connect Twilio or Vapi calling', icon: icons.call, path: '/settings/voice' },
  { title: 'Pipelines', detail: 'Stages a deal moves through', icon: icons.deal, path: '/settings/pipelines' },
  { title: 'Custom Fields', detail: 'Extra data on every contact', icon: icons.edit, path: '/settings/custom-fields' },
  { title: 'Custom Values', detail: 'Words you reuse in messages', icon: icons.note, path: '/settings/custom-values' },
]

const PHONE = [
  { title: 'Phone & texting', detail: 'Turn calls and texts on or off', icon: icons.message, path: '/settings/phone' },
  { title: 'Answering calls', detail: 'Hours, voicemail and missed calls', icon: icons.voicemail, path: '/settings/answering' },
  { title: 'Phone numbers', detail: 'Your Twilio numbers', icon: icons.call, path: '/settings/numbers' },
]

const ALERTS = [
  { title: 'Alerts', detail: 'Everything that happened, newest first', icon: icons.bell, path: '/notifications' },
  { title: 'Alert settings', detail: 'Pick what buzzes, and when', icon: icons.settings, path: '/alert-settings' },
  { title: 'Test my alerts', detail: 'Check this phone and send a real one', icon: icons.problem, path: '/alert-check' },
]

export default function SettingsScreen() {
  const router = useRouter()
  const { operator, signOut } = useSession()
  const lock = useAppLock()
  const [problem, setProblem] = useState<string | null>(null)

  const links = (rows: typeof ALERTS) =>
    rows.map((row) => (
      <Row
        key={row.path}
        title={row.title}
        detail={row.detail}
        icon={row.icon}
        onPress={() => router.push(row.path as never)}
      />
    ))

  return (
    <Screen title="Settings" top>
      <Heading>Business</Heading>
      <Card>{links(BUSINESS)}</Card>
      <Heading>Calls and texts</Heading>
      <Card>{links(PHONE)}</Card>
      <Heading>Alerts</Heading>
      <Card>{links(ALERTS)}</Card>
      <Heading>This phone</Heading>
      <Card>
        {Platform.OS !== 'web' && (
          <Row
            title="App lock"
            detail="Ask for your face, fingerprint or phone PIN to open the app"
            icon={icons.lock}
            right={
              <Toggle
                label="App lock"
                value={lock.on}
                onChange={async (on) => setProblem(await lock.setOn(on).catch(() => 'The app lock was not changed.'))}
              />
            }
          />
        )}
        {problem && <Problem text={problem} />}
        <Text className="text-slate-500 text-sm mt-3 mb-3">
          Signed in as {operator?.name || operator?.email || 'you'}
        </Text>
        <Button title="Sign out" tone="quiet" onPress={() => void signOut()} />
      </Card>
    </Screen>
  )
}

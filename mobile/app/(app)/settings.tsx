import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Platform } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { Button, Card, Heading, Icon, Problem, Row, Screen } from '@/components/ui'
import { useAppLock } from '@/lib/lock-context'
import { Toggle } from './alert-settings'
import { useSession } from '@/app/ctx'

const WORK = [
  { title: 'Deals', detail: 'Your pipeline, stage by stage', icon: icons.deal, path: '/pipelines' },
  { title: 'Tasks', detail: 'What is due and what is late', icon: icons.task, path: '/tasks' },
  { title: 'Calls', detail: 'Missed calls, voicemails and recordings', icon: icons.call, path: '/calls' },
  { title: 'Reviews', detail: 'Read them and ask for more', icon: icons.star, path: '/reviews' },
  { title: 'Site stats', detail: 'Who visits your website', icon: icons.stats, path: '/site-stats' },
  { title: 'Assistant', detail: 'Ask about your business or have it get something ready', icon: icons.draft, path: '/assistant' },
]

const ALERTS = [
  { title: 'Alerts', detail: 'Everything that happened, newest first', icon: icons.bell, path: '/notifications' },
  { title: 'Alert settings', detail: 'Pick what buzzes, and when', icon: icons.settings, path: '/alert-settings' },
  { title: 'Test my alerts', detail: 'Check this phone and send a real one', icon: icons.problem, path: '/alert-check' },
]

export default function MoreScreen() {
  const router = useRouter()
  const { operator, signOut } = useSession()
  const lock = useAppLock()
  const [problem, setProblem] = useState<string | null>(null)

  const links = (rows: typeof WORK) =>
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
      <Card className="mt-3">{links(WORK)}</Card>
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

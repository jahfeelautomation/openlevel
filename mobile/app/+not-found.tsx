import { router } from 'expo-router'
import { Button, Empty, Screen } from '@/components/ui'

export default function NotFoundScreen() {
  return (
    <Screen title="Not found">
      <Empty text="This screen doesn't exist." />
      <Button title="Go to Today" onPress={() => router.replace('/')} />
    </Screen>
  )
}

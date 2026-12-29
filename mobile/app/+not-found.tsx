import { router } from 'expo-router'
import { View } from 'react-native'
import { Button, Empty } from '@/components/ui'

export default function NotFoundScreen() {
  return (
    <View className="flex-1 justify-center bg-canvas p-6">
      <Empty text="This screen doesn't exist." />
      <Button title="Go to Today" onPress={() => router.replace('/')} />
    </View>
  )
}

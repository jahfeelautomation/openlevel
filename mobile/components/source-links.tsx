import { useRouter } from 'expo-router'
import { Pressable, View } from 'react-native'

import { Text } from '@/components/text'
import { type RecapSource, sourceName, sourcePath } from '@/lib/recap'

/** The records an AI line came from, each opening its own screen. `onHere` opens one the current screen shows itself. */
export function SourceLinks({ sources, onHere }: { sources: RecapSource[]; onHere?: (source: RecapSource) => void }) {
  const router = useRouter()
  return (
    <View className="flex-row flex-wrap">
      {sources.map((source) => {
        const key = `${source.kind}-${source.contact_id ?? ''}-${source.id}`
        const to = sourcePath(source)
        if (!to && (source.kind === 'details' || !onHere)) {
          return <Text key={key} className="mr-4 py-3 text-slate-500 text-sm">{sourceName(source)}</Text>
        }
        return (
          <Pressable
            key={key}
            accessibilityRole="link"
            className="mr-4 min-h-[44px] justify-center active:opacity-60"
            onPress={() => (to ? router.push(to as never) : onHere?.(source))}
          >
            <Text className="text-brand-500 text-sm underline">{sourceName(source)}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

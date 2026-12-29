import * as Notifications from 'expo-notifications'
import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { AppState, Platform, Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { api } from '@/lib/api'
import { COLORS } from '@/lib/colors'
import { icons } from './icons'
import { Icon } from './ui'

/** Unread alerts across every business. The phone's icon shows the same number. */
export function Bell() {
  const router = useRouter()
  const [unread, setUnread] = useState(0)
  const count = useCallback(() => {
    api
      .getAlerts()
      .then((page) => {
        setUnread(page.unread)
        if (Platform.OS !== 'web') return Notifications.setBadgeCountAsync(page.unread)
      })
      .catch(() => {})
  }, [])
  useFocusEffect(count)
  useEffect(() => {
    if (Platform.OS === 'web') return
    const arrived = Notifications.addNotificationReceivedListener(count)
    const woke = AppState.addEventListener('change', (state) => {
      if (state === 'active') count()
    })
    return () => {
      arrived.remove()
      woke.remove()
    }
  }, [count])

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unread ? `Alerts, ${unread} new` : 'Alerts'}
      onPress={() => router.push('/notifications')}
      className="w-11 h-11 items-center justify-center"
    >
      <Icon name={{ ios: 'bell.fill', android: 'notifications', web: 'notifications' }} color={COLORS.slate[600]} />
      {unread > 0 && (
        <View className="absolute top-0.5 right-0 bg-brand-600 rounded-full min-w-[18px] h-[18px] px-1 items-center justify-center">
          <Text className="text-white text-[11px] font-bold">{unread > 99 ? '99+' : unread}</Text>
        </View>
      )}
    </Pressable>
  )
}

export function SearchButton() {
  const router = useRouter()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Search"
      onPress={() => router.push('/search')}
      className="w-11 h-11 items-center justify-center"
    >
      <Icon name={icons.search} color={COLORS.slate[600]} />
    </Pressable>
  )
}

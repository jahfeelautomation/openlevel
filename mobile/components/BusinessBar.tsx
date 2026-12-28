import * as Notifications from 'expo-notifications'
import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { AppState, FlatList, Modal, Platform, Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '../app/ctx'
import { api } from '../lib/api'
import { useAppLock } from '../lib/lock-context'
import { icons } from './icons'
import { Icon } from './ui'

/** Unread alerts across every business. The phone's icon shows the same number. */
function Bell() {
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
      <Icon name={{ ios: 'bell.fill', android: 'notifications', web: 'notifications' }} color="#ffffff" />
      {unread > 0 && (
        <View className="absolute top-0.5 right-0 bg-lime rounded-full min-w-[18px] h-[18px] px-1 items-center justify-center">
          <Text className="text-zinc-950 text-[11px] font-bold">{unread > 99 ? '99+' : unread}</Text>
        </View>
      )}
    </Pressable>
  )
}

function SearchButton() {
  const router = useRouter()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Search"
      onPress={() => router.push('/search')}
      className="w-11 h-11 items-center justify-center"
    >
      <Icon name={icons.search} color="#ffffff" />
    </Pressable>
  )
}

/** The bar above every tab: which business is open and, with more than one, a way to switch. */
export function BusinessBar() {
  const { location, locations, selectLocation } = useSession()
  const insets = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const { locked } = useAppLock()
  const canSwitch = locations.length > 1

  return (
    <View className="bg-zinc-950 px-4 pb-2 flex-row items-center" style={{ paddingTop: insets.top + 8 }}>
      <Pressable
        disabled={!canSwitch}
        onPress={() => setOpen(true)}
        accessibilityRole={canSwitch ? 'button' : 'text'}
        accessibilityLabel={canSwitch ? `${location?.name}. Switch business` : location?.name}
        className="min-h-[44px] flex-row items-center flex-1"
      >
        <Text className="text-zinc-300 text-base font-semibold flex-shrink" numberOfLines={1}>
          {location?.name ?? 'No business on this login'}
        </Text>
        {canSwitch && <Text className="text-lime text-sm ml-3">Switch</Text>}
      </Pressable>
      <SearchButton />
      <Bell />

      <Modal visible={open && !locked} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable className="flex-1 bg-black/60" accessibilityLabel="Close" onPress={() => setOpen(false)} />
        <View className="bg-zinc-900 px-4 pt-4 max-h-[70%]" style={{ paddingBottom: insets.bottom + 16 }}>
          <Text className="text-white text-lg font-bold mb-2">Switch business</Text>
          <FlatList
            data={locations}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <Pressable
                className="min-h-[52px] justify-center border-b border-zinc-800"
                accessibilityRole="button"
                accessibilityState={{ selected: item.id === location?.id }}
                onPress={() => {
                  selectLocation(item.id)
                  setOpen(false)
                }}
              >
                <Text className={`text-base ${item.id === location?.id ? 'text-lime font-semibold' : 'text-white'}`}>
                  {item.name}
                </Text>
              </Pressable>
            )}
          />
        </View>
      </Modal>
    </View>
  )
}

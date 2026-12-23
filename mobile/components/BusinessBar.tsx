import { useState } from 'react'
import { FlatList, Modal, Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '../app/ctx'

/** The bar above every tab: which business is open and, with more than one, a way to switch. */
export function BusinessBar() {
  const { location, locations, selectLocation } = useSession()
  const insets = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const canSwitch = locations.length > 1

  return (
    <View className="bg-zinc-950 px-4 pb-2" style={{ paddingTop: insets.top + 8 }}>
      <Pressable
        disabled={!canSwitch}
        onPress={() => setOpen(true)}
        accessibilityRole={canSwitch ? 'button' : 'text'}
        accessibilityLabel={canSwitch ? `${location?.name}. Switch business` : location?.name}
        className="min-h-[44px] flex-row items-center"
      >
        <Text className="text-zinc-300 text-base font-semibold flex-shrink" numberOfLines={1}>
          {location?.name ?? 'No business on this login'}
        </Text>
        {canSwitch && <Text className="text-lime text-sm ml-3">Switch</Text>}
      </Pressable>

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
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

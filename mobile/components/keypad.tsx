import * as Haptics from 'expo-haptics'
import { Pressable, View } from 'react-native'
import { Text } from '@/components/text'

const KEYS = [['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', '+'], ['#', '']]

/** The twelve keys. Holding 0 types a plus, as on any phone. `dark` is for the call screen. */
export function Keypad({ onKey, dark = false, plus = false }: { onKey: (key: string) => void; dark?: boolean; plus?: boolean }) {
  const press = (key: string) => {
    void Haptics.selectionAsync()
    onKey(key)
  }
  return (
    <View className="flex-row flex-wrap justify-center self-center" style={{ width: 288 }}>
      {KEYS.map(([key, letters]) => (
        <View key={key} className="items-center justify-center" style={{ width: 96, height: 76 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={{ '*': 'Star', '#': 'Pound' }[key] ?? key}
            accessibilityHint={plus && key === '0' ? 'Hold for a plus sign' : undefined}
            onPress={() => press(key)}
            onLongPress={plus && key === '0' ? () => press('+') : undefined}
            className={`h-[66px] w-[66px] items-center justify-center rounded-full ${dark ? 'bg-white/10 active:bg-white/20' : 'border border-slate-200 bg-surface active:bg-slate-100'}`}
          >
            <Text maxFontSizeMultiplier={1.2} className={`text-2xl ${dark ? 'text-white' : 'text-ink'}`}>{key}</Text>
            {!!letters && (key !== '0' || plus) && (
              <Text maxFontSizeMultiplier={1.1} className={`text-[10px] ${dark ? 'text-white/60' : 'text-slate-500'}`}>{letters}</Text>
            )}
          </Pressable>
        </View>
      ))}
    </View>
  )
}

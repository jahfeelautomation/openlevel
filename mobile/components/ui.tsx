import { useFocusEffect, useRouter } from 'expo-router'
import { SymbolView, type SymbolViewProps } from 'expo-symbols'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput,
  View, type TextInputProps,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppLock } from '@/lib/lock-context'
import { icons } from './icons'
import { waitToOpen } from '@/lib/sheets'

export const LIME = '#d5eca2'
export type IconName = SymbolViewProps['name']

export function Icon({ name, size = 22, color = '#a1a1aa' }: { name: IconName; size?: number; color?: string }) {
  return <SymbolView name={name} size={size} tintColor={color} />
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')

/** Loads when the screen opens and again each time the person comes back to it. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Only the newest request may set the screen, so a slow old one cannot overwrite it.
  const latest = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++latest.current
    try {
      const next = await load()
      if (mine !== latest.current) return
      setData(next)
      setError(null)
    } catch (e) {
      if (mine === latest.current) setError(errorText(e))
    }
  }, deps)
  useFocusEffect(
    useCallback(() => {
      void reload()
      return () => {
        latest.current++
      }
    }, [reload]),
  )
  const refresh = async () => {
    setRefreshing(true)
    await reload()
    setRefreshing(false)
  }
  return { data, setData, error, reload, refreshing, refresh }
}

type Loaded = ReturnType<typeof useLoad<any>>

/** Spinner, or what went wrong, until the first load works. */
export function Waiting({ on }: { on: Loaded }) {
  return (
    <View className="flex-1 items-center justify-center p-8">
      {on.error ? (
        <>
          <Text className="text-zinc-300 text-base text-center mb-4">{on.error}</Text>
          <Button title="Try again" onPress={on.reload} />
        </>
      ) : (
        <ActivityIndicator color={LIME} />
      )}
    </View>
  )
}

export const pull = (on: Loaded) => (
  <RefreshControl refreshing={on.refreshing} onRefresh={on.refresh} tintColor={LIME} />
)

/** A screen with a back button and a title. `scroll` is off for screens that bring their own list. */
export function Screen({
  title, right, children, on, scroll = true, footer, tab = false,
}: {
  title: string
  /** One of the bottom tabs: nothing to go back to, and the business bar above already clears the top of the phone. */
  tab?: boolean
  right?: ReactNode
  children?: ReactNode
  on?: Loaded
  scroll?: boolean
  footer?: ReactNode
}) {
  const router = useRouter()
  const ready = !on || on.data !== null
  return (
    <SafeAreaView className="flex-1 bg-zinc-950" edges={tab ? [] : ['top', 'bottom']}>
      <View className="px-2 border-b border-zinc-800 flex-row items-center min-h-[56px]">
        {tab ? <View className="w-2" /> : <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          className="w-12 h-12 items-center justify-center"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        >
          <Icon name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} color="#ffffff" />
        </Pressable>}
        <Text className={`text-white font-bold flex-1 ${tab ? 'text-2xl' : 'text-lg'}`} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {right}
      </View>
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {!ready ? (
          <Waiting on={on} />
        ) : scroll ? (
          <ScrollView
            contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
            keyboardShouldPersistTaps="handled"
            refreshControl={on ? pull(on) : undefined}
          >
            {on?.error && <Problem text={on.error} />}
            {children}
          </ScrollView>
        ) : (
          <>
            {on?.error && <Problem text={on.error} />}
            {children}
          </>
        )}
        {footer}
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

export function Problem({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <View className="bg-red-950 rounded-xl px-4 py-3 mb-3" accessibilityRole="alert">
      <Text className="text-red-200 text-sm">{text}</Text>
    </View>
  )
}

export function Heading({ children }: { children: ReactNode }) {
  return <Text className="text-zinc-400 text-sm font-semibold mt-5 mb-2">{children}</Text>
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <View className={`bg-zinc-900 rounded-2xl p-4 mb-3 ${className}`}>{children}</View>
}

export function Empty({ text, icon }: { text: string; icon?: IconName }) {
  return (
    <View className="items-center justify-center py-16 px-8">
      {icon && <Icon name={icon} size={44} color="#52525b" />}
      <Text className="text-zinc-400 mt-4 text-base text-center">{text}</Text>
    </View>
  )
}

export function Button({
  title, onPress, tone = 'main', busy, disabled, className = '',
}: {
  title: string
  onPress: () => void
  tone?: 'main' | 'quiet' | 'danger'
  busy?: boolean
  disabled?: boolean
  className?: string
}) {
  const look = { main: 'bg-lime', quiet: 'bg-zinc-800', danger: 'bg-red-900' }[tone]
  const words = tone === 'main' ? 'text-zinc-950' : 'text-white'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      className={`min-h-[48px] rounded-xl px-5 items-center justify-center active:opacity-70 ${look} ${disabled ? 'opacity-40' : ''} ${className}`}
    >
      {busy ? (
        <ActivityIndicator color={tone === 'main' ? '#09090b' : '#ffffff'} />
      ) : (
        <Text className={`font-semibold text-base ${words}`}>{title}</Text>
      )}
    </Pressable>
  )
}

export function Row({
  title, detail, icon, right, onPress, dim, ticked,
}: {
  title: string
  detail?: string | null
  icon?: IconName
  right?: ReactNode
  onPress?: () => void
  dim?: boolean
  /** Shows a tick box in place of the icon. */
  ticked?: boolean
}) {
  const box = ticked !== undefined
  return (
    <Pressable
      disabled={!onPress}
      accessibilityRole={box ? 'checkbox' : onPress ? 'button' : undefined}
      accessibilityState={box ? { checked: ticked } : undefined}
      onPress={onPress}
      className="flex-row items-center min-h-[56px] py-3 px-4 border-b border-zinc-800 active:bg-zinc-900"
    >
      {box ? (
        <View className="mr-4 w-6 h-6 items-center justify-center">
          {ticked ? <Icon name={icons.task} color={LIME} /> : <View className="w-5 h-5 rounded-full border-2 border-zinc-500" />}
        </View>
      ) : (
        icon && (
          <View className="mr-4">
            <Icon name={icon} color={LIME} />
          </View>
        )
      )}
      <View className="flex-1 pr-3">
        <Text className={`text-base ${dim ? 'text-zinc-400' : 'text-white'}`}>{title}</Text>
        {!!detail && <Text className="text-zinc-400 text-sm mt-0.5">{detail}</Text>}
      </View>
      {right}
    </Pressable>
  )
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  return (
    <View className="mb-4">
      <Text className="text-zinc-300 text-sm mb-1.5">{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor="#71717a"
        className={`bg-zinc-900 text-white rounded-xl px-4 py-3 text-base min-h-[48px] ${input.multiline ? 'min-h-[96px]' : ''}`}
        textAlignVertical={input.multiline ? 'top' : 'center'}
        {...input}
      />
    </View>
  )
}

/** One choice out of a few, as a row of pills. */
export function Choices<T extends string>({
  options, value, onChange,
}: {
  options: { id: T; label: string }[]
  value: T | null
  onChange: (id: T) => void
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3 flex-grow-0">
      {options.map((option) => {
        const on = option.id === value
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(option.id)}
            className={`min-h-[44px] rounded-full px-4 mr-2 justify-center ${on ? 'bg-lime' : 'bg-zinc-800'}`}
          >
            <Text className={on ? 'text-zinc-950 font-semibold' : 'text-zinc-200'}>{option.label}</Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

let sheetClosedAt = 0

/** A panel that slides up from the bottom. */
export function Sheet({
  open, title, onClose, children,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const insets = useSafeAreaInsets()
  const { locked } = useAppLock()
  const wanted = open && !locked
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!wanted) return
    const timer = setTimeout(() => setReady(true), waitToOpen(Platform.OS, sheetClosedAt, Date.now()))
    return () => {
      clearTimeout(timer)
      setReady(false)
      sheetClosedAt = Date.now()
    }
  }, [wanted])
  return (
    <Modal visible={wanted && ready} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable className="flex-1 bg-black/60" accessibilityLabel="Close" onPress={onClose} />
        <View className="bg-zinc-950 border-t border-zinc-800 max-h-[80%]">
          <Text className="text-white text-lg font-bold px-4 pt-4 pb-2" accessibilityRole="header">
            {title}
          </Text>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 16 }}
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

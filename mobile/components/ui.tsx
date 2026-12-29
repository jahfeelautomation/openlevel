import { useFocusEffect, useRouter } from 'expo-router'
import { SymbolView, type SymbolViewProps } from 'expo-symbols'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator, KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, TextInput,
  View, type TextInputProps,
} from 'react-native'
import { Text } from '@/components/text'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { COLORS, GREEN, INK, LIME, WHITE } from '@/lib/colors'
import { slideTo } from '@/lib/row'
import { icons } from './icons'

export { Sheet } from './sheet'

export { GREEN, LIME }
export type IconName = SymbolViewProps['name']

export function Icon({ name, size = 22, color = COLORS.slate[400] }: { name: IconName; size?: number; color?: string }) {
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
          <Text className="text-slate-600 text-base text-center mb-4">{on.error}</Text>
          <Button title="Try again" onPress={on.reload} />
        </>
      ) : (
        <ActivityIndicator color={GREEN} />
      )}
    </View>
  )
}

export const pull = (on: Loaded) => (
  <RefreshControl refreshing={on.refreshing} onRefresh={on.refresh} tintColor={GREEN} />
)

/** The height of the bar with the menu button, without the phone's own bar above it. */
export const TOP_BAR = 48

/** A screen with a title, under the top bar. `scroll` is off for screens that bring their own list. */
export function Screen({
  title, right, children, on, scroll = true, footer, top = false,
}: {
  title: string
  /** One of the menu's own sections, so it has no Back button. */
  top?: boolean
  right?: ReactNode
  children?: ReactNode
  on?: Loaded
  scroll?: boolean
  footer?: ReactNode
}) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const ready = !on || on.data !== null
  return (
    <SafeAreaView className="flex-1 bg-canvas" edges={['bottom']}>
      <View className="px-2 flex-row items-center min-h-[56px]">
        {top ? <View className="w-2" /> : <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          className="w-12 h-12 items-center justify-center"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        >
          <Icon name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} color={INK} />
        </Pressable>}
        <Text className={`text-ink font-bold flex-1 text-xl`} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {right}
      </View>
      <KeyboardAvoidingView className="flex-1" behavior="padding" keyboardVerticalOffset={insets.top + TOP_BAR}>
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
        {!!footer && <View className="px-4 py-3 border-t border-slate-200">{footer}</View>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

export function Problem({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <View className="bg-rose-50 rounded-xl px-4 py-3 mb-3" accessibilityRole="alert">
      <Text className="text-rose-700 text-sm">{text}</Text>
    </View>
  )
}

export function Heading({ children }: { children: ReactNode }) {
  return <Text className="text-slate-500 text-sm font-semibold mt-5 mb-2">{children}</Text>
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <View className={`bg-surface rounded-2xl border border-slate-200 p-4 mb-3 ${className}`}>{children}</View>
}

export function Empty({ text, icon }: { text: string; icon?: IconName }) {
  return (
    <View className="items-center justify-center py-16 px-8">
      {icon && <Icon name={icon} size={44} color={COLORS.slate[300]} />}
      <Text className="text-slate-500 mt-4 text-base text-center">{text}</Text>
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
  const look = { main: 'bg-brand-600', quiet: 'border border-slate-200 bg-surface', danger: 'bg-rose-600' }[tone]
  const words = tone === 'quiet' ? 'text-ink' : 'text-white'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      className={`min-h-[48px] rounded-xl px-5 items-center justify-center active:opacity-70 ${look} ${disabled ? 'opacity-40' : ''} ${className}`}
    >
      {busy ? (
        <ActivityIndicator color={tone === 'quiet' ? INK : WHITE} />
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
      className="flex-row items-center min-h-[56px] py-3 px-4 border-b border-slate-200 active:bg-surface"
    >
      {box ? (
        <View className="mr-4 w-6 h-6 items-center justify-center">
          {ticked ? <Icon name={icons.task} color={GREEN} /> : <View className="w-5 h-5 rounded-full border-2 border-slate-400" />}
        </View>
      ) : (
        icon && (
          <View className="mr-4">
            <Icon name={icon} color={GREEN} />
          </View>
        )
      )}
      <View className="flex-1 pr-3">
        <Text className={`text-base ${dim ? 'text-slate-500' : 'text-ink'}`}>{title}</Text>
        {!!detail && <Text className="text-slate-500 text-sm mt-0.5">{detail}</Text>}
      </View>
      {right}
    </Pressable>
  )
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  return (
    <View className="mb-4">
      <Text className="text-slate-600 text-sm mb-1.5">{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={COLORS.slate[400]}
        className={`border border-slate-200 bg-white text-slate-900 rounded-lg px-4 py-3 text-base font-sans min-h-[48px] ${input.multiline ? 'min-h-[96px]' : ''}`}
        textAlignVertical={input.multiline ? 'top' : 'center'}
        {...input}
      />
    </View>
  )
}

/** One choice out of a few, as a row of pills that opens at the chosen one. */
export function Choices<T extends string>({
  options, value, onChange,
}: {
  options: { id: T; label: string }[]
  value: T | null
  onChange: (id: T) => void
}) {
  const row = useRef<ScrollView>(null)
  const shown = useRef({ from: 0, width: 0 })
  const pills = useRef<Record<string, { x: number; width: number }>>({})
  const showChosen = useCallback(() => {
    const x = slideTo(pills.current[value ?? ''], shown.current)
    if (x !== null) row.current?.scrollTo({ x, animated: false })
  }, [value])
  useEffect(showChosen, [showChosen])
  return (
    <ScrollView
      ref={row}
      horizontal
      showsHorizontalScrollIndicator={false}
      className="mb-3 flex-grow-0"
      scrollEventThrottle={16}
      onScroll={(e) => { shown.current.from = e.nativeEvent.contentOffset.x }}
      onLayout={(e) => { shown.current.width = e.nativeEvent.layout.width; showChosen() }}
      onContentSizeChange={showChosen}
    >
      {options.map((option) => {
        const on = option.id === value
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(option.id)}
            onLayout={(e) => {
              const { x, width } = e.nativeEvent.layout
              pills.current[option.id] = { x, width }
              if (on) showChosen()
            }}
            className={`min-h-[44px] rounded-full px-4 mr-2 justify-center ${on ? 'bg-brand-600' : 'bg-slate-100'}`}
          >
            <Text className={on ? 'text-white font-semibold' : 'text-slate-700'}>{option.label}</Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

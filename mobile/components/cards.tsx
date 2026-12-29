import type { PropsWithChildren, ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { INK } from '@/lib/colors'
import { Icon } from './ui'

/** The one thing to do next on a screen: dark card, one lime button. At most one per screen (src/components/ui/next-step-card.tsx). */
export function NextStepCard({ label, title, detail, action }: {
  label: string
  title: string
  detail?: string
  action?: { text: string; go: () => void }
}) {
  return (
    <View className="mb-4 rounded-2xl bg-ink p-5">
      <Text className="text-xs font-bold uppercase tracking-wide text-lime">{label}</Text>
      <Text className="mt-1 text-2xl font-bold text-white" accessibilityRole="header">{title}</Text>
      {!!detail && <Text className="mt-2 text-sm text-white/80">{detail}</Text>}
      {action && (
        <Pressable
          accessibilityRole="button"
          onPress={action.go}
          className="mt-4 min-h-[44px] flex-row items-center self-start rounded-lg bg-lime px-4 active:bg-lime-soft"
        >
          <Text className="mr-1.5 text-sm font-bold text-ink">{action.text}</Text>
          <Icon name={{ ios: 'arrow.up.right', android: 'arrow_outward', web: 'arrow_outward' }} size={16} color={INK} />
        </Pressable>
      )}
    </View>
  )
}

/** A white block with a heading, as on the website's Today page. */
export function Section({ title, more, children }: PropsWithChildren<{ title: string; more?: { text: string; go: () => void } }>) {
  return (
    <View className="mb-4 rounded-2xl border border-slate-200 bg-surface px-4 pb-2 pt-4">
      <Text className="text-sm font-bold text-ink" accessibilityRole="header">{title}</Text>
      <View className="mt-1">{children}</View>
      {more && (
        <Pressable accessibilityRole="button" onPress={more.go} className="min-h-[44px] justify-center self-start">
          <Text className="text-xs font-bold text-slate-500">{more.text}</Text>
        </Pressable>
      )}
    </View>
  )
}

/** One line in a Section. */
export function Line({ icon, first, onPress, children, below }: PropsWithChildren<{ icon: ReactNode; first?: boolean; onPress?: () => void; below?: ReactNode }>) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onPress={onPress}
      className={`min-h-[48px] flex-row py-3 active:bg-slate-50 ${first ? '' : 'border-t border-slate-200'}`}
    >
      <View className="mr-2.5 pt-0.5">{icon}</View>
      <View className="flex-1">
        {children}
        {below}
      </View>
    </Pressable>
  )
}

/** The pale yellow box around anything the AI suggests. It always says the change has not happened yet. */
export function Suggestion({ state, note, children }: PropsWithChildren<{ state: 'Not sent' | 'Not saved'; note: string }>) {
  return (
    <View className="rounded-2xl border border-suggest-line bg-suggest p-4">
      <Text className="text-xs font-bold uppercase tracking-wide text-suggest-ink">Agent suggestion / {state}</Text>
      <Text className="mb-3 mt-1 text-sm text-slate-700">{note}</Text>
      {children}
    </View>
  )
}

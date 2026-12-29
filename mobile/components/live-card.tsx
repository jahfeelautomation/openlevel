import type { ReactNode } from 'react'
import { Switch, View } from 'react-native'
import { COLORS } from '@/lib/colors'
import { popUp } from './ask'
import { Text } from './text'
import { Card } from './ui'

/** Whether the public can open something, with a question before that changes. */
export function LiveCard({ live, busy, on, off, ask, warn, onChange, children }: {
  live: boolean
  busy: boolean
  /** What being live, and being a draft, means here. */
  on: string
  off: string
  /** What happens when it goes live, and when it comes down. */
  ask: string
  warn: string
  onChange: (live: boolean) => void
  children?: ReactNode
}) {
  const turn = (next: boolean) =>
    popUp(next ? 'Put it live?' : 'Take it down?', next ? ask : warn, [
      { text: next ? 'Not yet' : 'Keep it live', style: 'cancel' },
      { text: next ? 'Put it live' : 'Take it down', style: next ? 'default' : 'destructive', onPress: () => onChange(next) },
    ])
  return (
    <Card>
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-base font-bold text-ink">{live ? 'Live' : 'Draft'}</Text>
          <Text className="text-xs text-slate-500">{live ? on : off}</Text>
        </View>
        <Switch accessibilityLabel="Live" value={live} disabled={busy} trackColor={{ true: COLORS.brand[600] }} onValueChange={turn} />
      </View>
      {children}
    </Card>
  )
}

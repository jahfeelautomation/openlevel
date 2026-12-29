import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { at, dayId, monthDays, nextMonth } from '@/lib/when'
import { Text } from './text'
import { Button, Row } from './ui'

const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

/** One calendar day, as 2026-06-30 or '' for none. A tap opens the month in place. */
export function Day({ label, value, onChange, none = 'No date' }: { label: string; value: string; onChange: (day: string) => void; none?: string }) {
  const today = dayId(new Date())
  const [month, setMonth] = useState<string | null>(null)
  const words = (day: string) => at(day, '12:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const pick = (day: string) => { onChange(day); setMonth(null) }
  return (
    <View className="mb-3">
      <Row title={value ? words(value) : none} detail={`${label}. Tap to change`} onPress={() => setMonth(month ? null : (value || today).slice(0, 7))} />
      {month && (
        <View className="rounded-2xl border border-slate-200 bg-white p-3">
          <View className="mb-2 flex-row items-center justify-between">
            <Step label="Month before" text="‹" onPress={() => setMonth(nextMonth(month, -1))} />
            <Text className="text-sm font-bold text-ink">{at(`${month}-01`, '12:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</Text>
            <Step label="Month after" text="›" onPress={() => setMonth(nextMonth(month, 1))} />
          </View>
          <View className="flex-row flex-wrap">
            {WEEK.map((d, i) => <Text key={i} className="w-[14.28%] text-center text-xs text-slate-500">{d}</Text>)}
            {monthDays(month).map((day, i) =>
              day ? (
                <Pressable
                  key={day}
                  accessibilityRole="button"
                  accessibilityLabel={words(day)}
                  accessibilityState={{ selected: day === value }}
                  className={`h-11 w-[14.28%] items-center justify-center rounded-lg ${day === value ? 'bg-brand-600' : ''}`}
                  onPress={() => pick(day)}
                >
                  <Text className={`text-sm ${day === value ? 'font-bold text-white' : day === today ? 'font-bold text-brand-600' : 'text-ink'}`}>{Number(day.slice(8))}</Text>
                </Pressable>
              ) : (
                <View key={`gap${i}`} className="h-11 w-[14.28%]" />
              ),
            )}
          </View>
          {!!value && <Button className="mt-2" title={none} tone="quiet" onPress={() => pick('')} />}
        </View>
      )}
    </View>
  )
}

function Step({ label, text, onPress }: { label: string; text: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} className="h-11 w-11 items-center justify-center active:opacity-70" onPress={onPress}>
      <Text className="text-2xl text-ink">{text}</Text>
    </Pressable>
  )
}

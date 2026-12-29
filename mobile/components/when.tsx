import { View } from 'react-native'
import { Text } from '@/components/text'

import { at, dayChoices, dayId, nextSlot, timeChoices, timeId } from '@/lib/when'
import { Choices } from './ui'

/** Pick a day, then a time. `none` adds a choice for no date at all. */
export function When({
  label, value, onChange, none, days = 60, step = 15,
}: {
  label: string
  value: Date | null
  onChange: (value: Date | null) => void
  none?: string
  days?: number
  step?: number
}) {
  const now = new Date()
  const dayOptions = dayChoices(now, days, value)
  return (
    <View className="mb-1">
      <Text className="text-slate-600 text-sm mb-1.5">{label}</Text>
      <Choices
        options={none ? [{ id: '', label: none }, ...dayOptions] : dayOptions}
        value={value ? dayId(value) : ''}
        onChange={(day) => onChange(day ? at(day, timeId(value ?? nextSlot(now, 30))) : null)}
      />
      {value && (
        <Choices options={timeChoices(step, value)} value={timeId(value)} onChange={(time) => onChange(at(dayId(value), time))} />
      )}
    </View>
  )
}

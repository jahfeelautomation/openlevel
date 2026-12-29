import { View } from 'react-native'

import { Text } from '@/components/text'
import { Choices, Field } from '@/components/ui'
import type { CustomField } from '@/lib/custom-fields'

/** The right box for one of the business's own fields. `none` names the choice that leaves it empty. */
export function FieldBox({ field, value, onChange, none }: { field: CustomField; value: string; onChange: (value: string) => void; none: string }) {
  const choices = field.type === 'dropdown' ? field.options : field.type === 'checkbox' ? ['Yes', 'No'] : null
  if (choices) {
    return (
      <View className="mb-2">
        <Text className="text-slate-600 text-sm mb-1.5">{field.label}</Text>
        <Choices options={[{ id: '', label: none }, ...choices.map((choice) => ({ id: choice, label: choice }))]} value={value} onChange={onChange} />
      </View>
    )
  }
  return (
    <Field
      label={field.type === 'date' ? `${field.label} (year-month-day)` : field.label}
      value={value}
      onChangeText={onChange}
      multiline={field.type === 'textarea'}
      maxLength={2000}
      keyboardType={field.type === 'number' ? 'decimal-pad' : field.type === 'date' ? 'numbers-and-punctuation' : 'default'}
      placeholder={field.type === 'date' ? '2027-03-01' : (field.placeholder ?? undefined)}
    />
  )
}

import { useState } from 'react'
import { View } from 'react-native'
import { Row } from './ui'

/** One choice from a long list. Shows what is chosen; a tap opens the list in place. */
export function Pick({ label, options, value, onChange, empty = 'Choose one' }: {
  label: string
  options: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  empty?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <View className="mb-3">
      <Row title={options.find((o) => o.id === value)?.label ?? empty} detail={open ? label : `${label}. Tap to change`} onPress={() => setOpen(!open)} />
      {open && options.map((o) => (
        <Row key={o.id} title={o.label} ticked={o.id === value} onPress={() => { onChange(o.id); setOpen(false) }} />
      ))}
    </View>
  )
}

import { Switch } from 'react-native'
import { COLORS, GREEN } from '@/lib/colors'

/** The app's one on/off switch, so every switch looks the same on both kinds of phone. */
export const Toggle = ({ label, value, onChange, disabled }: {
  label: string
  value: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
}) => (
  <Switch
    accessibilityLabel={label}
    value={value}
    disabled={disabled}
    onValueChange={onChange}
    trackColor={{ false: COLORS.slate[300], true: COLORS.brand[500] }}
    thumbColor={value ? GREEN : COLORS.slate[200]}
  />
)

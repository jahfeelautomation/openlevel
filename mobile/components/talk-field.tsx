import { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { Pressable, View, type TextInputProps } from 'react-native'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Field, Icon } from '@/components/ui'
import { GREEN, WHITE } from '@/lib/colors'
import { listening } from '@/lib/this-mic'

type Props = Omit<TextInputProps, 'value' | 'onChangeText'> & { label: string; value: string; onChangeText: (text: string) => void }

/** A text box that can also be talked into. What was said shows in the box, to be checked before saving. */
export function TalkField({ value, onChangeText, maxLength, ...field }: Props) {
  const id = useId()
  const { who, problem } = useSyncExternalStore(listening.subscribe, listening.get)
  const on = who === id
  const write = useRef(onChangeText)
  write.current = onChangeText
  useEffect(() => () => listening.leave(id), [id])

  const press = () =>
    on ? listening.stop(id) : void listening.start(id, value, (text) => write.current(maxLength ? text.slice(0, maxLength) : text))
  const type = (text: string) => {
    listening.leave(id)
    onChangeText(text)
  }
  return (
    <View className="mb-4">
      <View className="-mb-1">
        <Field {...field} value={value} onChangeText={type} maxLength={maxLength} multiline />
      </View>
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={on ? 'Stop talking' : `Talk to fill in ${field.label}`}
          accessibilityState={{ disabled: !!who && !on }}
          disabled={!!who && !on}
          onPress={press}
          className={`min-h-[44px] flex-row items-center rounded-lg px-4 active:opacity-70 ${on ? 'bg-rose-600' : 'bg-slate-100'} ${who && !on ? 'opacity-40' : ''}`}
        >
          <Icon name={on ? icons.stop : icons.talk} size={18} color={on ? WHITE : GREEN} />
          <Text className={`ml-2 text-base font-semibold ${on ? 'text-white' : 'text-ink'}`}>{on ? 'Stop' : 'Talk'}</Text>
        </Pressable>
        {on && <Text className="ml-3 flex-1 text-sm text-slate-600" accessibilityLiveRegion="polite">Listening. Say your note.</Text>}
      </View>
      {problem?.who === id && <Text className="mt-2 text-sm text-slate-600" accessibilityLiveRegion="polite">{problem.text}</Text>}
    </View>
  )
}

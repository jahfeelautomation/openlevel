import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { Keypad } from '@/components/keypad'
import { PickContact } from '@/components/pick-contact'
import { Text } from '@/components/text'
import { Button, Icon, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { COLORS } from '@/lib/colors'
import { callNumber, dialled, personWith, pressKey, reached } from '@/lib/live-call'
import { personName } from '@/lib/people'
import { callInApp, useCalls } from '@/lib/this-phone'

interface Known { id: string; name?: string | null; phones?: string[] | null }

/** Call any number from the business number. */
export default function Dial() {
  const router = useRouter()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const people = useLoad<Known[]>(async () => (await api.getContacts(loc)).contacts, [loc])
  const { act, busy, problem, clear } = useAct()
  const [typed, setTyped] = useState('')
  const [picking, setPicking] = useState(false)
  const who = personWith(people.data ?? [], typed)
  const { call } = useCalls()
  // Only a pick-up clears it: typing the same number again later must not.
  useEffect(() => {
    if (reached(call, typed)) setTyped('')
  }, [call?.ref, call?.since])

  const press = (key: string) => {
    clear()
    setTyped((was) => pressKey(was, key))
  }

  return (
    <Screen title="Keypad">
      <Problem text={problem} />
      <View className="mb-2 min-h-[84px] items-center justify-end">
        <Text className="text-3xl text-ink" numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={typed ? `Number ${dialled(typed)}` : 'No number yet'}>
          {dialled(typed) || ' '}
        </Text>
        {who ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Open ${personName(who)}`} onPress={() => router.push(`/contact/${who.id}`)} className="min-h-[36px] justify-center px-4">
            <Text className="text-base text-brand-500">{personName(who)}</Text>
          </Pressable>
        ) : (
          <View className="min-h-[36px]" />
        )}
      </View>
      <Keypad plus onKey={press} />
      <View className="mt-4 flex-row items-center self-center" style={{ width: 288 }}>
        <View className="flex-1 pr-2">
          <Button
            title="Call" busy={busy} disabled={!callNumber(typed)}
            onPress={() => void act(() => callInApp({ locationId: loc, phone: typed, name: who && personName(who), contactId: who?.id }))}
          />
        </View>
        <Pressable
          accessibilityRole="button" accessibilityLabel="Erase" disabled={!typed} onPress={() => press('back')}
          onLongPress={() => setTyped('')} className={`h-12 w-14 items-center justify-center ${typed ? '' : 'opacity-40'}`}
        >
          <Icon name={icons.erase} color={COLORS.slate[600]} />
        </Pressable>
      </View>
      <Text className="mt-3 text-center text-sm text-slate-500">They see the business number.</Text>
      <Button title="Choose a contact" tone="quiet" className="mt-5" onPress={() => setPicking(true)} />
      <PickContact
        open={picking} title="Who do you want to call?" locationId={loc} onClose={() => setPicking(false)}
        onPick={(person) => {
          setPicking(false)
          clear()
          setTyped(callNumber(person.phones?.[0] ?? '') ?? '')
        }}
      />
    </Screen>
  )
}

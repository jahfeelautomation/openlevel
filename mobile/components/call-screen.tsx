import { useRouter } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useState, type PropsWithChildren, type ReactNode } from 'react'
import { ActivityIndicator, BackHandler, Keyboard, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '@/app/ctx'
import { Text } from '@/components/text'
import { useAppLock } from '@/lib/lock-context'
import { COLORS, INK, LIME, WHITE } from '@/lib/colors'
import { callEnded, callLine, callNumber, dialled, pressKey, type LiveCall } from '@/lib/live-call'
import { phoneLabel } from '@/lib/people'
import { phone, startCalls, useCalls, useSound } from '@/lib/this-phone'
import { icons } from './icons'
import { Keypad } from './keypad'
import { Icon, type IconName } from './ui'
import { useAct } from './use-act'

/** The time now, kept moving while something on screen counts. */
function useNow(on: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

function Round({ icon, label, on = false, look = 'bg-white/10', color = WHITE, busy, disabled, onPress }: {
  icon: IconName
  label: string
  on?: boolean
  look?: string
  color?: string
  busy?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  return (
    <View className="items-center" style={{ width: 100 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on, disabled, busy }}
        disabled={disabled || busy}
        onPress={onPress}
        className={`h-[68px] w-[68px] items-center justify-center rounded-full active:opacity-70 ${on ? 'bg-lime' : look} ${disabled ? 'opacity-40' : ''}`}
      >
        {busy ? <ActivityIndicator color={on ? INK : color} /> : <Icon name={icon} size={28} color={on ? INK : color} />}
      </Pressable>
      <Text className="mt-2 text-center text-sm text-white/80" importantForAccessibility="no">{label}</Text>
    </View>
  )
}

function Wide({ title, onPress, quiet }: { title: string; onPress: () => void; quiet?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className={`mt-3 min-h-[48px] items-center justify-center rounded-xl px-5 active:opacity-70 ${quiet ? 'bg-white/10' : 'bg-lime'}`}
    >
      <Text className={`text-base font-semibold ${quiet ? 'text-white' : 'text-ink'}`}>{title}</Text>
    </Pressable>
  )
}

/** The whole screen in the menu's dark green, with who is on the call at the top. */
function Cover({ call, line, corner, children }: { call: LiveCall; line: string; corner?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const { locations } = useSession()
  const business = locations.length > 1 ? locations.find((one) => one.id === call.locationId)?.name : null
  const number = call.number.startsWith('+') ? phoneLabel(call.number) : null
  return (
    <View style={StyleSheet.absoluteFill} className="bg-ink" accessibilityViewIsModal>
      <StatusBar style="light" />
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24, paddingHorizontal: 24 }}
      >
        <View className="h-12 flex-row">{corner}</View>
        <View className="items-center pb-6 pt-4">
          <Text accessibilityRole="header" numberOfLines={2} className="text-center text-3xl font-bold text-white">{call.who}</Text>
          {!!number && number !== call.who && <Text className="mt-1 text-base text-white/70">{number}</Text>}
          <Text className="mt-2 text-center text-lg text-lime">{line}</Text>
          {!!business && <Text className="mt-1 text-sm text-white/60">{business}</Text>}
        </View>
        {children}
      </ScrollView>
    </View>
  )
}

const Problem = ({ text }: { text: string | null }) =>
  text ? <Text accessibilityRole="alert" className="mb-4 rounded-xl bg-white/10 px-4 py-3 text-center text-sm text-white">{text}</Text> : null

/** Someone is calling. An iPhone shows its own screen for this. */
function Ringing({ call, onAnswer }: { call: LiveCall; onAnswer: () => void }) {
  const { act, busy, problem } = useAct()
  const other = useCalls().call
  const busyLine = other && !callEnded(other) ? 'Calling you. Answering ends the call you are on.' : 'Calling you'
  return (
    <Cover call={call} line={busyLine}>
      <View className="flex-1 justify-end">
        <Problem text={problem} />
        <View className="flex-row justify-around pb-6">
          <Round icon={icons.hangUp} label="Decline" look="bg-rose-600" disabled={busy} onPress={() => void act(phone.decline)} />
          <Round
            icon={icons.call} label="Answer" look="bg-lime" color={INK} busy={busy}
            onPress={() => void act(phone.answer).then((ok) => ok && onAnswer())}
          />
        </View>
      </View>
    </Cover>
  )
}

function OnCall({ call, third, onSmall }: { call: LiveCall; third: string | null; onSmall: () => void }) {
  const router = useRouter()
  const { selectLocation } = useSession()
  const { act, busy, problem, clear } = useAct()
  const over = callEnded(call)
  const now = useNow(!over)
  const sound = useSound(!over)
  const [open, setOpen] = useState<'keys' | 'sound' | 'transfer' | null>(null)
  const [typed, setTyped] = useState('')
  const talking = call.since !== null && !over

  const show = (next: typeof open) => {
    clear()
    setTyped('')
    setOpen(next)
  }
  // Back closes the keypad or list before it makes the call small.
  useEffect(() => {
    if (!open) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(null)
      return true
    })
    return () => back.remove()
  }, [open])
  const openContact = (then?: string) => {
    if (call.locationId) selectLocation(call.locationId)
    if (over) phone.clear()
    else onSmall()
    router.navigate(`/contact/${call.contactId}${then ? `?then=${then}` : ''}`)
  }

  const corner = !over && (
    <Pressable accessibilityRole="button" accessibilityLabel="Make the call small" onPress={onSmall} className="-ml-3 h-12 w-12 items-center justify-center">
      <Icon name={icons.smaller} size={30} color={WHITE} />
    </Pressable>
  )

  if (over) {
    return (
      <Cover call={call} line={callLine(call, now)}>
        <View className="flex-1 justify-end">
          {!!call.contactId && call.since !== null && <Wide title="Add a note about this call" onPress={() => openContact('note')} />}
          {!!call.contactId && <Wide quiet title="Open contact" onPress={() => openContact()} />}
          <Wide quiet title="Done" onPress={phone.clear} />
        </View>
      </Cover>
    )
  }

  const end = <Round icon={icons.hangUp} label={third ? 'Leave' : 'End'} look="bg-rose-600" onPress={() => void phone.hangUp().catch(() => {})} />
  const back = <Round icon={icons.close} label="Close" onPress={() => show(null)} />
  const to = callNumber(typed)

  return (
    <Cover call={call} line={callLine(call, now)} corner={corner}>
      <View className="flex-1 justify-end">
        <Problem text={problem} />
        {!!third && <Text className="mb-4 text-center text-base text-white/80">{`${phoneLabel(third)} is joining. Leave when you are ready and they stay connected.`}</Text>}
        {open === 'keys' && (
          <>
            <Text className="mb-3 h-8 text-center text-2xl text-white" numberOfLines={1} ellipsizeMode="head">{typed}</Text>
            <Keypad dark onKey={(key) => { setTyped((was) => was + key); void phone.keys(key).catch(() => {}) }} />
            <View className="mt-4 flex-row justify-center">{back}{end}</View>
          </>
        )}
        {open === 'transfer' && (
          <>
            <Text className="text-center text-sm text-white/70">Who should join? They see the business number.</Text>
            <Text className="my-3 h-8 text-center text-2xl text-white" numberOfLines={1}>{dialled(typed)}</Text>
            <Keypad dark plus onKey={(key) => setTyped((was) => pressKey(was, key))} />
            <View className="mt-4 flex-row justify-center">
              {typed ? <Round icon={icons.erase} label="Erase" onPress={() => setTyped((was) => pressKey(was, 'back'))} /> : back}
              <Round
                icon={icons.call} label="Bring in" look="bg-lime" color={INK} busy={busy} disabled={!to}
                onPress={() => void act(() => phone.transfer(to!)).then((ok) => ok && show(null))}
              />
              {!!typed && back}
            </View>
          </>
        )}
        {open === 'sound' && (
          <>
            {sound.all.map((one) => (
              <Wide
                key={one.uuid}
                quiet={one.uuid !== sound.now?.uuid}
                title={one.type === 'earpiece' ? 'Phone' : one.type === 'speaker' ? 'Speaker' : one.name}
                onPress={() => void act(() => one.select()).then((ok) => ok && show(null))}
              />
            ))}
            <View className="mt-6 flex-row justify-center">{back}{end}</View>
          </>
        )}
        {open === null && (
          <>
            <View className="flex-row justify-center">
              <Round icon={icons.mute} label="Mute" on={call.muted} onPress={() => void act(() => phone.mute(!call.muted))} />
              <Round icon={icons.keypad} label="Keypad" disabled={!talking} onPress={() => show('keys')} />
              <Round
                icon={sound.now?.type === 'bluetooth' ? icons.headset : icons.speaker} label="Speaker" on={sound.now?.type === 'speaker'}
                onPress={() => void act(async () => { if (await sound.press()) setOpen('sound') })}
              />
            </View>
            <View className="mt-5 flex-row justify-center">
              <Round icon={icons.pause} label="Hold" on={call.held} busy={busy} disabled={!talking} onPress={() => void act(() => phone.hold(!call.held))} />
              {/* Only a call placed here can be handed on. */}
              <Round icon={icons.addPerson} label="Transfer" disabled={!talking || !call.ref || !!third} onPress={() => show('transfer')} />
              <Round icon={icons.person} label="Contact" disabled={!call.contactId} onPress={() => openContact()} />
            </View>
            <View className="mt-8 flex-row justify-center">{end}</View>
          </>
        )}
      </View>
    </Cover>
  )
}

/** The call as a bar along the bottom, so the rest of the app can be used while talking. */
function Bar({ call, onOpen }: { call: LiveCall; onOpen: () => void }) {
  const insets = useSafeAreaInsets()
  const now = useNow(true)
  return (
    <View className="flex-row items-center bg-ink pl-4 pr-2" style={{ paddingBottom: insets.bottom }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`On a call with ${call.who}. Open the call`} onPress={onOpen} className="min-h-[56px] flex-1 flex-row items-center">
        <Icon name={icons.call} color={LIME} size={20} />
        <Text numberOfLines={1} className="ml-3 flex-1 text-base font-semibold text-white">{call.who}</Text>
        <Text className="px-3 text-sm text-lime">{callLine(call, now)}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="End call" onPress={() => void phone.hangUp().catch(() => {})} className="h-12 w-12 items-center justify-center">
        <View className="h-10 w-10 items-center justify-center rounded-full bg-rose-600">
          <Icon name={icons.hangUp} color={WHITE} size={20} />
        </View>
      </Pressable>
    </View>
  )
}

/** Holds the app and draws the call over it. Sits above every screen, so moving around never ends a call. */
export function CallHost({ children }: PropsWithChildren) {
  const { session, locations } = useSession()
  const { call, ringing: inbound, third } = useCalls()
  const { locked } = useAppLock()
  const [small, setSmall] = useState(false)
  const on = !!call
  const over = !!call && callEnded(call)
  const ringing = Platform.OS === 'android' ? inbound : null
  const covered = !!ringing || (on && !small)

  const ids = locations.map((one) => one.id).join(' ')
  useEffect(() => {
    if (session) void startCalls(ids.split(' ').filter(Boolean))
  }, [session, ids])

  useEffect(() => {
    if (!on) setSmall(false)
  }, [on])
  // A finished call has nothing to come back to, unless it went wrong.
  useEffect(() => {
    if (over && small) call?.problem ? setSmall(false) : phone.clear()
  }, [over, small, call])

  useEffect(() => {
    if (!covered || locked) return
    Keyboard.dismiss()
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!ringing) over ? phone.clear() : setSmall(true)
      return true
    })
    return () => back.remove()
  }, [covered, locked, ringing, over])

  return (
    <View className="flex-1" style={{ backgroundColor: COLORS.canvas }}>
      <View className="flex-1" accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        {children}
      </View>
      {!!call && small && !over && <Bar call={call} onOpen={() => setSmall(false)} />}
      {!!call && !small && <OnCall call={call} third={third} onSmall={() => setSmall(true)} />}
      {!!ringing && <Ringing call={ringing} onAnswer={() => setSmall(false)} />}
    </View>
  )
}

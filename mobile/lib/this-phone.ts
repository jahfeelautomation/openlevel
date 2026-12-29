/** Calls on this phone: the Twilio connection, and which businesses may ring here. Lives outside the screens, so a call outlasts them. */
import { Voice, type AudioDevice } from '@twilio/voice-react-native-sdk'
import { requestRecordingPermissionsAsync } from 'expo-audio'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { PermissionsAndroid, Platform } from 'react-native'
import { api } from './api'
import { callNumber, nextSound } from './live-call'
import { createPhone, type PhoneLine, type Ring } from './phone'
import { createRinging } from './ringing'

const voice = Platform.OS === 'web' ? null : new Voice()
// An iPhone has to be listening before the push that brings a call arrives, so this cannot wait for sign-in.
if (Platform.OS === 'ios') voice?.initializePushRegistry().catch(() => {})

const pass = (locationId: string): Promise<{ token: string; canRing: boolean }> =>
  api.change(locationId, 'POST', 'dialer/token', { platform: Platform.OS })

/** Asks for the microphone, and on Android for headsets, which a call can do without. */
export async function askForMicrophone(): Promise<boolean> {
  const { granted } = await requestRecordingPermissionsAsync()
  if (granted && Platform.OS === 'android' && Platform.Version >= 31) {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT).catch(() => null)
  }
  return granted
}

export const phone = createPhone({
  connect: async (token, params, name) => {
    if (!voice) throw new Error('Calls need the phone app.')
    return (await voice.connect(token, { params, contactHandle: name, notificationDisplayName: name })) as unknown as PhoneLine
  },
  token: async (locationId) => (await pass(locationId)).token,
  answered: async (locationId, ref) => (await api.get(locationId, `dialer/calls/${ref}`)).answered,
  hold: (locationId, ref, on) => api.change(locationId, 'POST', `dialer/calls/${ref}/hold`, { on }),
  transfer: (locationId, ref, to) => api.change(locationId, 'POST', `dialer/calls/${ref}/transfer`, { to }),
  microphone: askForMicrophone,
  now: Date.now,
  later: (run) => {
    const timer = setTimeout(run, 1500)
    return () => clearTimeout(timer)
  },
})

/** Calls a number from the business number, as it was typed or saved. False when the call could not go out. */
export async function callInApp(who: { locationId: string; phone?: string | null; name?: string | null; contactId?: string | null }) {
  const to = callNumber(who.phone ?? '')
  if (!to) throw new Error('That does not look like a full phone number.')
  return phone.place({ locationId: who.locationId, to, name: who.name, contactId: who.contactId })
}

export const ringing = createRinging({
  isOn: async (locationId) => (await api.get(locationId, 'dialer/ringing')).on,
  setOn: (locationId, on) => api.change(locationId, 'PUT', 'dialer/ringing', { on }),
  token: pass,
  register: async (token) => voice?.register(token),
  unregister: async (token) => voice?.unregister(token),
})

let listening = false
async function listen() {
  if (!voice || listening) return
  listening = true
  voice.on(Voice.Event.CallInvite, (invite) => phone.ringing(invite as unknown as Ring))
  // What the phone's own call alert says. The server always sends a name.
  await voice.setIncomingCallContactHandleTemplate('${name}').catch(() => {})
  // A call may have come in, or been answered, before the app was open.
  const [calls, invites] = await Promise.all([voice.getCalls(), voice.getCallInvites()])
  calls.forEach((call) => phone.resume(call as unknown as PhoneLine))
  invites.forEach((invite) => phone.ringing(invite as unknown as Ring))
}

/** Once signed in: picks up calls for every business this person chose. Never stops anyone from using the app. */
export async function startCalls(locationIds: string[]) {
  if (!voice) return
  await listen().catch((e) => console.warn('Calls did not start', e))
  await ringing.start(locationIds)
}

/** Signing out: ends the call and takes this phone off every list, waiting only so long for a weak signal. */
export async function stopCalls() {
  if (!voice) return
  await phone.hangUp().catch(() => {})
  phone.clear()
  await Promise.race([ringing.stop(), new Promise((done) => setTimeout(done, 4000))])
}

export const useCalls = () => useSyncExternalStore(phone.subscribe, phone.get)

/** Where the call is heard: the phone, its speaker, or a headset. */
export function useSound(on: boolean) {
  const [sound, setSound] = useState<{ all: AudioDevice[]; now?: AudioDevice }>({ all: [] })
  useEffect(() => {
    if (!voice || !on) return
    const changed = (all: AudioDevice[], now?: AudioDevice) => setSound({ all, now })
    voice.on(Voice.Event.AudioDevicesUpdated, changed)
    voice.getAudioDevices().then(({ audioDevices, selectedDevice }) => changed(audioDevices, selectedDevice), () => {})
    return () => void voice.off(Voice.Event.AudioDevicesUpdated, changed)
  }, [on])
  return {
    ...sound,
    /** True when the person has to choose from the list. An iPhone brings its own list. */
    press: async () => {
      const next = nextSound(sound.all, sound.now)
      if (next === 'ask' && Platform.OS === 'ios') await voice?.showAvRoutePickerView()
      else if (next === 'ask') return true
      else await next?.select()
      return false
    },
  }
}

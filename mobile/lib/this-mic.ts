/** Turns speech into text with the phone's own service. No sound is kept. */
import { ExpoSpeechRecognitionModule as speech } from 'expo-speech-recognition'
import { AppState, Platform } from 'react-native'
import { callEnded } from './live-call'
import { createListening } from './listening'
import { phone } from './this-phone'

const onACall = () => {
  const { call } = phone.get()
  return !!call && !callEnded(call)
}

export const listening = createListening({
  allowed: async () => (await speech.requestPermissionsAsync()).granted,
  onACall,
  start: () =>
    speech.start({
      lang: 'en-US',
      interimResults: true,
      continuous: true,
      maxAlternatives: 1,
      addsPunctuation: true,
      iosTaskHint: 'dictation',
      // An iPhone that can do it without sending the sound anywhere does, which also has no time limit.
      requiresOnDeviceRecognition: Platform.OS === 'ios' && speech.supportsOnDeviceRecognition(),
    }),
  stop: () => speech.stop(),
  abort: () => speech.abort(),
})

speech.addListener('start', () => listening.began())
speech.addListener('result', (event) => listening.heard(event.results[0]?.transcript ?? '', event.isFinal))
speech.addListener('error', (event) => listening.failed(event.error))
speech.addListener('end', () => listening.ended())

const giveUpMicrophone = () => {
  const { who } = listening.get()
  if (who) listening.leave(who)
}
// A call needs the microphone more, and nobody expects to be heard once the app is out of sight.
phone.subscribe(() => { if (onACall()) giveUpMicrophone() })
AppState.addEventListener('change', (state) => { if (state === 'background') giveUpMicrophone() })

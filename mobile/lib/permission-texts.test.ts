import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))

// Apple looks at what the packages inside the app could ask for, not only at what the app does ask for.
describe('texts for iPhone permissions the app never asks for', () => {
  it('has one for every guarded feature a package brings along', () => {
    expect(Object.keys(read('plugins/unused-permissions.json')).sort()).toEqual([
      'NSCalendarsFullAccessUsageDescription',
      'NSCalendarsUsageDescription',
      'NSLocationAlwaysAndWhenInUseUsageDescription',
      'NSMotionUsageDescription',
      'NSRemindersFullAccessUsageDescription',
      'NSRemindersUsageDescription',
    ])
  })

  it('is listed before the packages that take those texts out again', () => {
    const names = read('app.json').expo.plugins.map((p: string | [string]) => (Array.isArray(p) ? p[0] : p))
    const at = names.indexOf('./plugins/unused-permissions')
    expect(at).toBeGreaterThanOrEqual(0)
    for (const name of ['expo-audio', 'expo-image-picker', 'expo-calendar', 'expo-location']) expect(at).toBeLessThan(names.indexOf(name))
  })
})

describe('the microphone, which calls and spoken notes need', () => {
  const options = Object.fromEntries(read('app.json').expo.plugins.filter(Array.isArray))

  it('is asked for in the same words by every package that can use it', () => {
    const words = 'OpenLevel uses the microphone when you call a customer, answer a call or say a note.'
    expect(options['expo-speech-recognition'].microphonePermission).toBe(words)
    expect(options['@twilio/voice-react-native-sdk'].microphoneUsageDescription).toBe(words)
    expect(options['expo-audio'].microphonePermission).toBe(words)
    // False here also takes the permission away from the whole Android app, and calls would have no sound.
    expect(options['expo-image-picker'].microphonePermission).toBe(words)
  })

  it('comes with a reason for turning speech into text', () => {
    expect(options['expo-speech-recognition'].speechRecognitionPermission).toBe('OpenLevel turns what you say into text when you say a note.')
  })

  it('is not asked for as the app opens, and a call does not open the app over the lock screen', () => {
    expect(options['@twilio/voice-react-native-sdk']).toMatchObject({ apsEnvironment: 'production', launcherPermissionPrompt: false, launcherWindowFlags: false })
  })
})

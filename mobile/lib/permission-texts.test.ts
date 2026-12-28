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
      'NSMicrophoneUsageDescription',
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

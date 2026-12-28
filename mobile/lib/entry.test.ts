import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const root = join(__dirname, '..')

/**
 * Android starts the app without drawing a screen when a button on an alert is pressed while it is closed.
 * Screens, and everything only they load, never run then, so the alert code has to load before them.
 */
test('the alert code loads before the first screen', () => {
  const { main } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { main: string }
  expect(existsSync(join(root, main))).toBe(true)
  const loaded = [...readFileSync(join(root, main), 'utf8').matchAll(/^import '([^']+)'/gm)].map(([, name]) => name)
  expect(loaded).toEqual(['./lib/push', 'expo-router/entry'])
})

/** Turned into plain data while the app is in front, an alert counts as a silent push and is never shown. */
test('Android hands an alert over as plain data only when the app is not in front', () => {
  const service = 'modules/alert-buttons/android/src/main/java/com/jahfeelautomation/openlevel/alerts/AlertService.kt'
  const code = readFileSync(join(root, service), 'utf8')
  expect(code).toMatch(/if \([^{]*!ExpoHandlingDelegate\(this\)\.isAppInForeground\(\)[^{]*DRAW_IT_YOURSELF/)
})

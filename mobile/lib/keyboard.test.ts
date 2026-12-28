import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const root = join(__dirname, '..')

const screens = ['app', 'components'].flatMap((folder) =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx'))
    .map((file) => join(folder, file)))

/**
 * With behavior="height" the shrunken height is ignored: `flex-1` becomes flexGrow and flexBasis here,
 * and React Native only switches off `flex`. The keyboard then covers the box being typed in.
 */
test('every screen that makes room for the keyboard does it with padding', () => {
  const used = screens.flatMap((file) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/<KeyboardAvoidingView[^>]*>/g)]
      .map(([tag]) => ({ file, behavior: /behavior=("[^"]*"|\{[^}]*\})/.exec(tag)?.[1] })))
  expect(used.length).toBeGreaterThan(0)
  expect(used.filter(({ behavior }) => behavior !== '"padding"')).toEqual([])
})

/** Screen already makes room for the keyboard. A second one around it leaves a keyboard-sized gap. */
test('no screen makes room for the keyboard twice', () => {
  const twice = screens.filter((file) => {
    const text = readFileSync(join(root, file), 'utf8')
    return !file.endsWith('ui.tsx') && text.includes('<Screen') && text.includes('<KeyboardAvoidingView')
  })
  expect(twice).toEqual([])
})

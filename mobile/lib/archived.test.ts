import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

/** Archiving says "You can bring them back from Archived", so the app needs that place. */
test('archived people can be found and brought back in the app', () => {
  expect(read('app/(app)/contacts.tsx')).toContain("router.push('/archived')")
  const screen = read('app/(app)/archived.tsx')
  expect(screen).toContain("'/contacts/archived'")
  expect(screen).toMatch(/`\/contacts\/\$\{[\w.]+\}\/restore`/)
})

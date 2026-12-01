import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, test } from 'vitest'

// The mobile tsconfig needs Expo's packages, which the API does not install. Compile the one plain helper instead.
const file = new URL('../../openconnector/lib/message-status.ts', import.meta.url)
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const { messageStatusLabel } = await import(
  /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(outputText)}`
)

// Mobile shows every saved message, so an unsent one must never look like a sent one.
const out = (fields: object) => messageStatusLabel({ direction: 'outbound', ...fields })

test('mobile labels a reply that was not sent or not confirmed', () => {
  expect(out({ status: 'failed' })).toBe('Not sent')
  expect(out({ status: 'uncertain', needs_check: true })).toBe('Not confirmed')
  expect(out({ status: 'sending', needs_check: true })).toBe('Not confirmed')
  expect(out({ status: 'sending' })).toBe('Sending…')
  expect(out({ status: 'draft' })).toBe('Old draft, never sent')
})

test("mobile shows a person's answer about an unconfirmed reply", () => {
  expect(out({ status: 'failed', resolved_at: '2026-01-01' })).toBe('Marked as not sent')
  expect(out({ status: 'sent', resolved_at: '2026-01-01' })).toBe('Marked as sent')
})

test('mobile adds no label to sent or customer messages', () => {
  expect(out({ status: 'sent' })).toBeNull()
  expect(messageStatusLabel({ direction: 'inbound', status: 'received' })).toBeNull()
})

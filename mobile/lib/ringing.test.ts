import { expect, it, vi } from 'vitest'
import { createRinging } from './ringing'

function setup(on: Record<string, boolean>, over: Record<string, unknown> = {}) {
  const deps = {
    isOn: vi.fn(async (loc: string) => on[loc] ?? false),
    setOn: vi.fn(async (loc: string, next: boolean) => void (on[loc] = next)),
    token: vi.fn(async (loc: string) => ({ token: `token-${loc}`, canRing: true })),
    register: vi.fn(async (_token: string) => {}),
    unregister: vi.fn(async (_token: string) => {}),
    ...over,
  }
  return { deps, ringing: createRinging(deps as never) }
}

it('signs this phone up only for the businesses the person said yes to', async () => {
  const { deps, ringing } = setup({ a: true, b: false })
  await ringing.start(['a', 'b'])
  expect(deps.register.mock.calls).toEqual([['token-a']])
})

it('one business that cannot be reached does not stop the next', async () => {
  const { deps, ringing } = setup({ a: true, b: true })
  deps.token.mockRejectedValueOnce(new Error('off'))
  await ringing.start(['a', 'b'])
  expect(deps.register.mock.calls).toEqual([['token-b']])
})

it('turning it on says whether calls can really ring here yet', async () => {
  const { deps, ringing } = setup({})
  expect(await ringing.turn('a', true)).toBe(true)
  deps.token.mockResolvedValueOnce({ token: 'x', canRing: false })
  expect(await ringing.turn('b', true)).toBe(false)
  expect(deps.register).toHaveBeenCalledTimes(1)
})

it('turning it off works even when the phone cannot be taken off the list', async () => {
  const on = { a: true }
  const { deps, ringing } = setup(on)
  deps.unregister.mockRejectedValueOnce(new Error('offline'))
  await ringing.turn('a', false)
  expect(on.a).toBe(false)
})

it('signing out takes this phone off every business it rang for, with a fresh pass, and keeps the choice', async () => {
  const on = { a: true, b: true }
  const { deps, ringing } = setup(on)
  await ringing.start(['a', 'b'])
  await ringing.stop()
  expect(deps.unregister.mock.calls).toEqual([['token-a'], ['token-b']])
  expect(deps.token).toHaveBeenCalledTimes(4)
  expect(on).toEqual({ a: true, b: true })
  await ringing.stop()
  expect(deps.unregister).toHaveBeenCalledTimes(2)
})

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { startNotifySweeper } from './notify-sweeper'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('runs every job at once and then every minute, and one failing does not stop the other', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const reminders = vi.fn(async () => {
    throw new Error('database is down')
  })
  const receipts = vi.fn(async () => {})
  const stop = startNotifySweeper([reminders, receipts])
  await vi.advanceTimersByTimeAsync(0)
  expect([reminders.mock.calls.length, receipts.mock.calls.length]).toEqual([1, 1])
  expect(logged).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect([reminders.mock.calls.length, receipts.mock.calls.length]).toEqual([2, 2])
  stop()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(receipts).toHaveBeenCalledTimes(2)
})

test('a slow run is never doubled up', async () => {
  let finish = () => {}
  const slow = vi.fn(() => new Promise<void>((done) => (finish = done)))
  const stop = startNotifySweeper([slow])
  await vi.advanceTimersByTimeAsync(300_000)
  expect(slow).toHaveBeenCalledTimes(1)
  finish()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(slow).toHaveBeenCalledTimes(2)
  stop()
})

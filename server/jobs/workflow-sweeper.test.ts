import { startWorkflowSweeper } from './workflow-sweeper'

const INTERVAL = 5000

/** A database with nothing due. Each sweep asks for a due run exactly once, so that claim is what counts as a sweep. */
function idleDb(onQuery: () => Promise<void> = async () => {}) {
  const db = {
    sweeps: 0,
    async query<T>(sql: string): Promise<T[]> {
      if (!sql.includes('SKIP LOCKED')) return []
      db.sweeps++
      await onQuery()
      return []
    },
  }
  return db
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('sweeps as soon as it starts, so overdue runs do not wait after a restart', async () => {
  const db = idleDb()
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(0)
  expect(db.sweeps).toBe(1)
  stop()
})

test('keeps sweeping at the interval', async () => {
  const db = idleDb()
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(INTERVAL - 1)
  expect(db.sweeps).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(db.sweeps).toBe(2)
  await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(db.sweeps).toBe(3)
  stop()
})

test('an error is logged and the next sweep still happens', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  let failures = 1
  const db = idleDb(async () => {
    if (failures-- > 0) throw new Error('database is down')
  })
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(0)
  expect(logged).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(db.sweeps).toBe(2)
  stop()
})

test('a slow sweep finishes before the next one is scheduled', async () => {
  let finish = () => {}
  const db = idleDb(() => new Promise<void>((resolve) => (finish = resolve)))
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(INTERVAL * 3)
  expect(db.sweeps).toBe(1)

  finish()
  await vi.advanceTimersByTimeAsync(INTERVAL)
  expect(db.sweeps).toBe(2)
  stop()
})

test('stopping cancels the next sweep', async () => {
  const db = idleDb()
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(0)
  stop()
  await vi.advanceTimersByTimeAsync(INTERVAL * 3)
  expect(db.sweeps).toBe(1)
})

test('stopping during a sweep does not schedule another', async () => {
  let finish = () => {}
  const db = idleDb(() => new Promise<void>((resolve) => (finish = resolve)))
  const stop = startWorkflowSweeper({ db }, INTERVAL)
  await vi.advanceTimersByTimeAsync(0)
  stop()
  finish()
  await vi.advanceTimersByTimeAsync(INTERVAL * 3)
  expect(db.sweeps).toBe(1)
})

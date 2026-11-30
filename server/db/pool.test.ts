import { type AddressInfo, type Server, type Socket, createServer } from 'node:net'
import { createPool } from './pool'

// AuthenticationOk, then ReadyForQuery: enough for pg to consider itself logged in.
const LOGGED_IN = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49])

let server: Server | undefined
const sockets = new Set<Socket>()

/** A Postgres that goes silent: either before login, or on the first query. */
async function silentPostgres({ login }: { login: boolean }): Promise<string> {
  const listening = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('data', () => {
      if (login) socket.write(LOGGED_IN)
    })
  })
  server = listening
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve))
  return `postgres://test@127.0.0.1:${(listening.address() as AddressInfo).port}/test`
}

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  vi.restoreAllMocks()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)))
})

/** 'stuck' if the query has neither finished nor failed after a second. */
async function outcome(url: string): Promise<string> {
  const pool = createPool(url, 100)
  const query = pool.query('SELECT 1').then(
    () => 'answered',
    () => 'failed',
  )
  const stuck = new Promise<string>((resolve) => setTimeout(() => resolve('stuck'), 1000))
  return Promise.race([query, stuck])
}

// The workflow sweeper runs one query at a time, so a query that never returns
// would stop every waiting run until the server restarts.
test('a query the database never answers fails instead of hanging', async () => {
  expect(await outcome(await silentPostgres({ login: true }))).toBe('failed')
})

test('a connection the database never accepts fails instead of hanging', async () => {
  expect(await outcome(await silentPostgres({ login: false }))).toBe('failed')
})

// pg reports this as an 'error' event, which crashes the process if unhandled.
test('losing an idle connection is logged instead of crashing the server', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const pool = createPool(await silentPostgres({ login: true }), 1000)
  const client = await pool.connect()
  client.release()
  expect(pool.idleCount).toBe(1)

  for (const socket of sockets) socket.destroy()
  await vi.waitFor(() => expect(pool.idleCount).toBe(0))
  // Only the message: the error itself carries the client and its login details.
  expect(logged.mock.calls).toEqual([['idle database connection lost:', 'Connection terminated unexpectedly']])
})

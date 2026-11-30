import { Pool } from 'pg'

/**
 * The API's connection pool. By default pg waits forever for a connection or an
 * answer. The workflow sweeper runs one query at a time, so one stalled query
 * would stop every waiting run until a restart. These limits make it fail, and
 * the sweeper tries again. A timed-out query may still have been saved, which is
 * why each workflow step is saved together with its effect.
 */
export function createPool(connectionString: string, timeoutMs = 30_000): Pool {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
  })
  // Without a listener, losing an idle connection (say, when Postgres restarts)
  // would crash the API. The pool has already dropped it and will open another.
  // Log only the message: the error also carries the client and its login details.
  pool.on('error', (err) => console.error('idle database connection lost:', err.message))
  return pool
}

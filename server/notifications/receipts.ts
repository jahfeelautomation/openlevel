import type { Database } from '../db/database'
import { type PushReceipts, fetchExpoReceipts } from './expo-push'

/** Expo suggests waiting this long before asking whether Apple or Google took an alert. */
const READY_AFTER = "interval '15 minutes'"
/** Expo keeps its answers for about a day. */
const GIVE_UP_AFTER = "interval '1 day'"
const GROUP = 300

export interface ReceiptDeps {
  db: Database
  receipts?: PushReceipts
  now?: () => Date
  log?: (...args: unknown[]) => void
}

/** Asks what happened to alerts already sent, and forgets phones that no longer have the app. */
export async function checkReceipts({ db, receipts = fetchExpoReceipts, now = () => new Date(), log = console.error }: ReceiptDeps): Promise<void> {
  const at = now()
  const waiting = await db.query<{ ticket_id: string }>(
    `SELECT ticket_id FROM push_receipts WHERE created_at <= $1::timestamptz - ${READY_AFTER} ORDER BY created_at LIMIT ${GROUP}`,
    [at],
  )
  if (!waiting.length) return
  const answers = await receipts(waiting.map((r) => r.ticket_id))
  const gone: string[] = []
  for (const [id, answer] of Object.entries(answers)) {
    if (answer.status !== 'error') continue
    if (answer.details?.error === 'DeviceNotRegistered') gone.push(id)
    else log('A phone alert was not delivered:', answer.details?.error ?? 'unknown reason')
  }
  // A phone that signed in again after the alert is working, so it stays.
  await db.query(
    `DELETE FROM push_tokens p USING push_receipts r
      WHERE r.ticket_id = ANY($1::text[]) AND p.token = r.token AND p.updated_at <= r.created_at`,
    [gone],
  )
  await db.query(
    `DELETE FROM push_receipts WHERE ticket_id = ANY($1::text[]) OR created_at <= $2::timestamptz - ${GIVE_UP_AFTER}`,
    [Object.keys(answers), at],
  )
}

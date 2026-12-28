import type { Database } from '../db/database'
import type { PushSender } from './expo-push'
import type { AlertKind } from './kinds'

interface Deps {
  db: Database
  push?: PushSender
}

interface About {
  locationId: string
  /** The conversation, contact, task or visit the alerts open. */
  id: string
  screen?: string
  kinds?: AlertKind[]
  /** Only this person's alerts. Left out: everyone's, because it is dealt with. */
  only?: string
  /** Leaves later alerts alone, like a customer writing again while the answer was going out. */
  before?: Date | string
}

/** Marks alerts about one thing as read and takes them off the phones. Once it is dealt with, "Remind me in an hour"
 *  is off too; only looking at it leaves the reminder on. Never throws: what the person did still counts. */
export async function markDealtWith({ db, push }: Deps, about: About): Promise<void> {
  try {
    const read = await db.query<{ id: string; operator_id: string }>(
      `UPDATE notifications
          SET read_at = coalesce(read_at, now()), remind_at = CASE WHEN $5::text IS NULL THEN NULL ELSE remind_at END
        WHERE location_id = $1 AND target->>'id' = $2
          AND (read_at IS NULL OR ($5::text IS NULL AND remind_at IS NOT NULL))
          AND ($3::text IS NULL OR target->>'screen' = $3)
          AND ($4::text[] IS NULL OR kind = ANY($4::text[]))
          AND ($5::text IS NULL OR operator_id = $5)
          AND ($6::timestamptz IS NULL OR created_at <= $6::timestamptz)
        RETURNING id, operator_id`,
      [about.locationId, about.id, about.screen ?? null, about.kinds ?? null, about.only ?? null, about.before ?? null],
    )
    const people = new Map<string, string[]>()
    for (const { id, operator_id } of read) people.set(operator_id, [...(people.get(operator_id) ?? []), id])
    await takeOffPhones({ db, push }, people)
  } catch (err) {
    console.error('Could not mark alerts as dealt with:', err instanceof Error ? err.message : err)
  }
}

/** Takes alerts off each person's phones and corrects the number on the app's icon. Never throws. */
export async function takeOffPhones({ db, push }: Deps, people: Map<string, string[] | 'all'>): Promise<void> {
  if (!push || !people.size) return
  try {
    const phones = await db.query<{ operator_id: string; token: string; unread: number }>(
      `SELECT p.operator_id, p.token,
              (SELECT count(*)::int FROM notifications n
                WHERE n.operator_id = p.operator_id AND n.in_bell AND n.read_at IS NULL AND n.cleared_at IS NULL
                  AND EXISTS (SELECT 1 FROM operator_locations o
                               WHERE o.operator_id = n.operator_id AND o.location_id = n.location_id)) AS unread
         FROM push_tokens p WHERE p.operator_id = ANY($1::text[]) ORDER BY p.token`,
      [[...people.keys()]],
    )
    if (!phones.length) return
    await push(phones.map((p) => ({
      to: p.token, contentAvailable: true, badge: p.unread,
      data: { gone: people.get(p.operator_id) ?? [], unread: p.unread },
    })))
  } catch (err) {
    console.error('Could not clear alerts from a phone:', err instanceof Error ? err.message : err)
  }
}

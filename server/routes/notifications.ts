import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { markDealtWith, takeOffPhones } from '../notifications/dealt-with'
import type { PushMessage, PushSender } from '../notifications/expo-push'
import { ALERT_KINDS, type AlertKind } from '../notifications/kinds'
import { snooze } from '../notifications/snooze'
import { type AlertSettings, loadSettings, saveSettings } from '../notifications/settings'

const PAGE = 50
const isKind = (kind: string): kind is AlertKind => Object.hasOwn(ALERT_KINDS, kind)
const isTimezone = (timeZone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const settingsBody = z.object({
  timezone: z.string().refine(isTimezone).optional(),
  onlyMine: z.boolean().optional(),
  quiet: z.object({ from: clock, to: clock }).nullable().optional(),
  remindBefore: z.number().int().min(5).max(10_080).optional(),
  summaryAt: clock.optional(),
  kinds: z
    .record(z.string(), z.object({ push: z.boolean().optional(), bell: z.boolean().optional() }))
    .refine((kinds) => Object.keys(kinds).every(isKind))
    .optional(),
})
/** No ids means every alert. */
const which = z.object({ ids: z.array(z.string()).max(500).optional() })
/** Or every alert about one thing the person just opened. */
const seen = which.extend({
  about: z.object({ locationId: z.string().min(1), screen: z.string().min(1), id: z.string().min(1) }).optional(),
})

/** What is in this person's bell: not cleared, and from a business they still belong to. */
const IN_BELL = `n.operator_id = $1 AND n.in_bell AND n.cleared_at IS NULL
  AND EXISTS (SELECT 1 FROM operator_locations o WHERE o.operator_id = n.operator_id AND o.location_id = n.location_id)`

/** One person's bell and alert settings, across all of their businesses. Mounted behind operatorAuth. */
export function notificationsRoute({ db, push }: { db: Database; push?: PushSender }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  const unread = async (me: string) => {
    const rows = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM notifications n WHERE ${IN_BELL} AND n.read_at IS NULL`,
      [me],
    )
    return rows[0]?.n ?? 0
  }

  app.get('/', async (c) => {
    const me = c.get('operatorId')
    const asked = Number(c.req.query('limit'))
    const limit = asked >= 1 && asked <= PAGE ? Math.floor(asked) : PAGE
    // The marker is the last alert's time and id, so alerts from the same moment are never skipped.
    const [at, id] = (c.req.query('before') ?? '').split('_')
    const from = at && id && !Number.isNaN(Date.parse(at)) ? [at, id] : null
    const rows = await db.query<Record<string, any>>(
      `SELECT n.id, n.kind, n.title, n.body, n.target, n.location_id, l.name AS location_name, n.created_at, n.read_at
         FROM notifications n JOIN locations l ON l.id = n.location_id
        WHERE ${IN_BELL} ${from ? 'AND (n.created_at, n.id) < ($3::timestamptz, $4)' : ''}
        ORDER BY n.created_at DESC, n.id DESC LIMIT $2`,
      [me, limit + 1, ...(from ?? [])],
    )
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id, kind: r.kind, title: r.title, body: r.body, target: r.target,
      locationId: r.location_id, locationName: r.location_name,
      createdAt: new Date(r.created_at).toISOString(), readAt: r.read_at,
    }))
    const last = items.at(-1)
    return c.json({
      items,
      unread: await unread(me),
      next: rows.length > limit && last ? `${last.createdAt}_${last.id}` : null,
    })
  })

  app.post('/read', zValidator('json', seen), async (c) => {
    const me = c.get('operatorId')
    const { ids, about } = c.req.valid('json')
    if (about) {
      await markDealtWith({ db, push }, { ...about, only: me })
      return c.json({ unread: await unread(me) })
    }
    await db.query(
      `UPDATE notifications SET read_at = coalesce(read_at, now()), remind_at = NULL
        WHERE operator_id = $1 AND (read_at IS NULL OR remind_at IS NOT NULL) AND ($2::text[] IS NULL OR id = ANY($2::text[]))`,
      [me, ids ?? null],
    )
    await takeOffPhones({ db, push }, new Map([[me, ids ?? 'all']]))
    return c.json({ unread: await unread(me) })
  })

  app.post('/clear', zValidator('json', which), async (c) => {
    const me = c.get('operatorId')
    await db.query(
      `UPDATE notifications SET cleared_at = now(), remind_at = NULL
        WHERE operator_id = $1 AND cleared_at IS NULL AND ($2::text[] IS NULL OR id = ANY($2::text[]))`,
      [me, c.req.valid('json').ids ?? null],
    )
    await takeOffPhones({ db, push }, new Map([[me, c.req.valid('json').ids ?? 'all']]))
    return c.json({ unread: await unread(me) })
  })

  app.post('/snooze', zValidator('json', z.object({ id: z.string().min(1) })), async (c) => {
    const me = c.get('operatorId')
    const { id } = c.req.valid('json')
    if (!(await snooze(db, me, id))) return c.json({ error: 'That alert is gone.' }, 404)
    await takeOffPhones({ db, push }, new Map([[me, [id]]]))
    return c.json({ ok: true })
  })

  app.get('/settings', async (c) => {
    const me = c.get('operatorId')
    const kinds = Object.entries(ALERT_KINDS).filter(([kind]) => kind !== 'test').map(([kind, info]) => ({ kind, ...info }))
    return c.json({ settings: (await loadSettings(db, [me])).get(me) ?? {}, kinds })
  })

  app.put('/settings', zValidator('json', settingsBody), async (c) => {
    const settings = c.req.valid('json') as AlertSettings
    await saveSettings(db, c.get('operatorId'), settings)
    return c.json({ settings })
  })

  // The person asked for this one, so it ignores quiet hours and switches.
  // It answers with what really happened, so the app can say what to fix.
  app.post('/test', zValidator('json', z.object({ token: z.string().optional() })), async (c) => {
    const me = c.get('operatorId')
    const phones = await db.query<{ token: string }>(
      'SELECT token FROM push_tokens WHERE operator_id = $1 AND ($2::text IS NULL OR token = $2) ORDER BY token',
      [me, c.req.valid('json').token ?? null],
    )
    if (!phones.length) return c.json({ phones: 0, sent: 0, problem: 'not_registered' })
    if (!push) return c.json({ phones: phones.length, sent: 0, problem: 'not_set_up' })
    const messages: PushMessage[] = phones.map((p) => ({
      to: p.token, title: 'Test alert', body: 'Alerts are working on this phone.',
      sound: ALERT_KINDS.test.sound, channelId: 'test', priority: 'high', data: { screen: 'notifications', kind: 'test' },
    }))
    try {
      const tickets = await push(messages)
      const errors = tickets.map((t) => (t.status === 'error' ? (t.details?.error ?? 'refused') : null))
      const gone = phones.filter((_, i) => errors[i] === 'DeviceNotRegistered').map((p) => p.token)
      if (gone.length) await db.query('DELETE FROM push_tokens WHERE token = ANY($1::text[])', [gone])
      return c.json({
        phones: phones.length,
        sent: tickets.filter((t) => t.status === 'ok').length,
        problem: errors.find(Boolean) ?? null,
      })
    } catch (err) {
      console.error('Could not send a test alert:', err)
      return c.json({ phones: phones.length, sent: 0, problem: 'unreachable' })
    }
  })

  return app
}

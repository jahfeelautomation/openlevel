import type { Database } from '../db/database'
import { isUniqueViolation } from './db-errors'
import { metaApp, seal, unseal } from './meta-config'
import { type MetaGraph, type MetaPage, isNotAllowed, isSignedOut } from './meta-graph'

/** One location's connected Page and Instagram account (workflows/social-inbox/CONTEXT.md). */
export type MetaProblem = 'signin' | 'permission' | 'not_signed_up' | 'token'

export interface MetaConnection {
  location_id: string
  page_id: string
  page_name: string | null
  ig_id: string | null
  ig_username: string | null
  token: string
  problem: MetaProblem | null
  checked_at: string | null
  last_event_at: string | null
}

/** The switch, on a `locations` row called l. Missing means off. */
export const SWITCH_ON = `COALESCE(l.settings -> 'social_inbox' ->> 'on', '') = 'true'`
/** Without these deliveries the inbox gets nothing. message_echoes brings replies typed in the Messenger app. */
const FIELDS = ['messages', 'message_echoes']
const CHOICE_MINUTES = 30

export async function getConnection(db: Database, locationId: string): Promise<MetaConnection | undefined> {
  return (await db.query<MetaConnection>('SELECT * FROM meta_connections WHERE location_id = $1', [locationId]))[0]
}

/** The Page's token, or null after marking the connection broken because it cannot be opened. */
export async function pageToken(db: Database, connection: MetaConnection): Promise<string | null> {
  const token = unseal(connection.token, connection.location_id)
  if (token === null) await setProblem(db, connection, 'token')
  return token
}

/** Only for the sign-in it was found on: a reconnect that happened meanwhile is not marked. */
export async function setProblem(db: Database, connection: MetaConnection, problem: MetaProblem | null): Promise<void> {
  await db.query('UPDATE meta_connections SET problem = $3, checked_at = now() WHERE location_id = $1 AND token = $2', [
    connection.location_id,
    connection.token,
    problem,
  ])
}

/** What the settings page and the inbox warning show. Never holds a token. */
export async function socialInboxStatus(db: Database, locationId: string) {
  const [row] = await db.query<{ on: boolean }>(`SELECT ${SWITCH_ON} AS "on" FROM locations l WHERE l.id = $1`, [locationId])
  const c = await getConnection(db, locationId)
  return {
    on: row?.on === true,
    configured: metaApp() !== undefined,
    connection: c
      ? {
          page_name: c.page_name,
          ig_username: c.ig_username,
          state: c.problem ? 'broken' : 'ok',
          problem: c.problem,
          checked_at: c.checked_at,
          last_event_at: c.last_event_at,
        }
      : null,
    choices: (await waitingPages(db, locationId)).map((p) => ({ page_id: p.id, page_name: p.name, ig_username: p.igUsername })),
  }
}

/** False when it cannot be turned on because nothing is connected. */
export async function setSwitch(db: Database, locationId: string, on: boolean, operatorId: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE locations SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{social_inbox}', $2::jsonb, true)
      WHERE id = $1 AND ($3::boolean = false OR EXISTS (SELECT 1 FROM meta_connections WHERE location_id = $1))
      RETURNING id`,
    [locationId, JSON.stringify({ on, changedBy: operatorId, changedAt: new Date().toISOString() }), on],
  )
  return rows.length > 0
}

export async function savePageChoices(db: Database, locationId: string, pages: MetaPage[]): Promise<void> {
  await db.query(
    `INSERT INTO meta_page_choices (location_id, pages, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))
     ON CONFLICT (location_id) DO UPDATE SET pages = EXCLUDED.pages, expires_at = EXCLUDED.expires_at`,
    [locationId, seal(JSON.stringify(pages), locationId), CHOICE_MINUTES],
  )
}

export async function waitingPages(db: Database, locationId: string): Promise<MetaPage[]> {
  const [row] = await db.query<{ pages: string }>(
    'SELECT pages FROM meta_page_choices WHERE location_id = $1 AND expires_at > now()',
    [locationId],
  )
  const plain = row ? unseal(row.pages, locationId) : null
  return plain ? (JSON.parse(plain) as MetaPage[]) : []
}

/**
 * Sign the Page up for deliveries, then save it. The Page's current list is read first and kept, because Meta
 * replaces the whole list. If it cannot be read, nothing is changed. Throws a MetaError when Meta says no.
 */
export async function connectPage(
  db: Database,
  graph: MetaGraph,
  locationId: string,
  page: MetaPage,
  operatorId: string,
): Promise<'connected' | 'taken'> {
  const app = metaApp()
  if (!app) throw new Error('Meta is not set up on this server')
  const [taken] = await db.query(
    'SELECT 1 FROM meta_connections WHERE location_id <> $1 AND (page_id = $2 OR ig_id = $3)',
    [locationId, page.id, page.igId],
  )
  if (taken) return 'taken'
  const current = (await graph.signedUpFields(page.id, page.token, app.appId)) ?? []
  await graph.signUp(page.id, page.token, [...new Set([...current, ...FIELDS])])
  try {
    await db.query(
      `WITH chosen AS (DELETE FROM meta_page_choices WHERE location_id = $1)
       INSERT INTO meta_connections (location_id, page_id, page_name, ig_id, ig_username, token, connected_by, checked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (location_id) DO UPDATE SET page_id = EXCLUDED.page_id, page_name = EXCLUDED.page_name,
         ig_id = EXCLUDED.ig_id, ig_username = EXCLUDED.ig_username, token = EXCLUDED.token,
         connected_by = EXCLUDED.connected_by, connected_at = now(), checked_at = now(), problem = NULL`,
      [locationId, page.id, page.name, page.igId, page.igUsername, seal(page.token, locationId), operatorId],
    )
  } catch (err) {
    if (isUniqueViolation(err)) return 'taken'
    throw err
  }
  return 'connected'
}

/** Switch off and forget the token. Saved messages stay. Nothing is changed on Facebook. */
export async function disconnect(db: Database, locationId: string, operatorId: string): Promise<void> {
  await setSwitch(db, locationId, false, operatorId)
  await db.query(
    `WITH chosen AS (DELETE FROM meta_page_choices WHERE location_id = $1)
     DELETE FROM meta_connections WHERE location_id = $1`,
    [locationId],
  )
}

/** Ask Meta whether deliveries still come. Only a clear answer changes what is shown; a passing fault does not. */
export async function checkConnection(db: Database, graph: MetaGraph, connection: MetaConnection): Promise<void> {
  const app = metaApp()
  if (!app) return
  const token = await pageToken(db, connection)
  if (token === null) return
  try {
    const fields = await graph.signedUpFields(connection.page_id, token, app.appId)
    await setProblem(db, connection, fields?.includes('messages') ? null : 'not_signed_up')
  } catch (err) {
    if (isSignedOut(err)) await setProblem(db, connection, 'signin')
    else if (isNotAllowed(err)) await setProblem(db, connection, 'permission')
    else {
      // No clear answer: keep whatever is shown, and ask again next time.
      await db.query('UPDATE meta_connections SET checked_at = now() WHERE location_id = $1 AND token = $2', [
        connection.location_id,
        connection.token,
      ])
    }
  }
}

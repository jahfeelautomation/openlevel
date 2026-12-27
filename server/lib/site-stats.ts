import { z } from 'zod'
import type { Database } from '../db/database'

/**
 * Website stats for a location, read from a self-hosted Umami database.
 *
 * OpenLevel does not track visitors itself. It reads counts from the Umami
 * install named by SITE_STATS_DATABASE_URL (a read-only login is enough), and
 * each location stores WHICH website in that install is its own. Counts only:
 * nothing here reads or returns a visitor's address or any per-person row.
 */

export interface SiteStatsWindow {
  visitors: number
  views: number
}

export interface SiteStatsRow {
  label: string
  count: number
}

export interface SiteStatsDay {
  day: string
  visitors: number
  views: number
}

export interface SiteStats {
  name: string
  domain: string
  last24h: SiteStatsWindow
  last7d: SiteStatsWindow
  last30d: SiteStatsWindow
  /** One row per day that had a visit, oldest first, last 30 days. */
  daily: SiteStatsDay[]
  /** Where each visit started, last 30 days. */
  sources: SiteStatsRow[]
  topPages: SiteStatsRow[]
  /** Named button clicks and other tracked actions, last 30 days. */
  actions: SiteStatsRow[]
}

export interface SiteStatsSite {
  id: string
  name: string
  domain: string
}

export interface SiteStatsSource {
  /** Every website in the stats install, for the owner's picker. */
  sites(): Promise<SiteStatsSite[]>
  /** Counts for one website, or null when that website is not in the install. */
  stats(websiteId: string): Promise<SiteStats | null>
}

/** What a location stores under settings.siteStats. Both fields are public ids:
 *  the website id is printed in the site's own tracking tag. No credential. */
export const siteStatsSettingSchema = z
  .object({
    websiteId: z.union([z.string().uuid(), z.literal('')]),
    dashboardUrl: z.union([
      z.literal(''),
      z
        .string()
        .trim()
        .max(300)
        .refine((value) => {
          try {
            return new URL(value).protocol === 'https:'
          } catch {
            return false
          }
        }, 'Use a full https link.'),
    ]),
  })
  .strict()

export type SiteStatsSetting = z.infer<typeof siteStatsSettingSchema>

const EMPTY_SETTING: SiteStatsSetting = { websiteId: '', dashboardUrl: '' }

export async function getSiteStatsSetting(db: Database, locationId: string): Promise<SiteStatsSetting> {
  const rows = await db.query<{ value: unknown }>(
    "SELECT settings -> 'siteStats' AS value FROM locations WHERE id = $1",
    [locationId],
  )
  const parsed = siteStatsSettingSchema.safeParse(rows[0]?.value)
  return parsed.success ? parsed.data : EMPTY_SETTING
}

export async function setSiteStatsSetting(db: Database, locationId: string, value: SiteStatsSetting): Promise<void> {
  await db.query(
    `UPDATE locations
        SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{siteStats}', $2::jsonb, true)
      WHERE id = $1`,
    [locationId, JSON.stringify(value)],
  )
}

/**
 * New contacts in the last 30 days grouped by where they came from. A tag that
 * starts with "src-" (for example src-instagram, set by the site that signed the
 * person up) wins, because it says where the person came from; otherwise the
 * contact's own source (form:..., manual, an import) is used.
 */
export async function contactsBySource(db: Database, locationId: string): Promise<SiteStatsRow[]> {
  const rows = await db.query<{ label: string; count: number | string }>(
    `SELECT COALESCE(
              (SELECT substr(t, 5) FROM unnest(tags) AS t WHERE t LIKE 'src-%' AND length(t) > 4
                ORDER BY length(t) DESC, t LIMIT 1),
              NULLIF(btrim(source), ''),
              'Not recorded') AS label,
            count(*)::int AS count
       FROM contacts
      WHERE location_id = $1 AND archived_at IS NULL AND created_at > now() - interval '30 days'
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 8`,
    [locationId],
  )
  return rows.map((r) => ({ label: r.label, count: Number(r.count) }))
}

const toRows = (rows: { label: string | null; count: number | string }[]): SiteStatsRow[] =>
  rows.map((r) => ({ label: r.label ?? '', count: Number(r.count) }))

/** Reads an Umami (v2 or v3) Postgres database. `db` should be a read-only login. */
export function umamiSiteStats(db: Database): SiteStatsSource {
  return {
    async sites() {
      const rows = await db.query<{ id: string; name: string; domain: string | null }>(
        `SELECT website_id::text AS id, name, domain FROM website WHERE deleted_at IS NULL ORDER BY created_at`,
      )
      return rows.map((r) => ({ id: r.id, name: r.name, domain: r.domain ?? '' }))
    },

    async stats(websiteId) {
      const site = await db.query<{ name: string; domain: string | null }>(
        `SELECT name, domain FROM website WHERE website_id = $1::uuid AND deleted_at IS NULL`,
        [websiteId],
      )
      if (!site[0]) return null

      const totals = await db.query<Record<'v1' | 'p1' | 'v7' | 'p7' | 'v30' | 'p30', number | string>>(
        `SELECT
           count(DISTINCT session_id) FILTER (WHERE created_at > now() - interval '24 hours')::int AS v1,
           count(*) FILTER (WHERE event_type = 1 AND created_at > now() - interval '24 hours')::int AS p1,
           count(DISTINCT session_id) FILTER (WHERE created_at > now() - interval '7 days')::int AS v7,
           count(*) FILTER (WHERE event_type = 1 AND created_at > now() - interval '7 days')::int AS p7,
           count(DISTINCT session_id)::int AS v30,
           count(*) FILTER (WHERE event_type = 1)::int AS p30
         FROM website_event
         WHERE website_id = $1::uuid AND created_at > now() - interval '30 days'`,
        [websiteId],
      )
      const daily = await db.query<{ day: string; visitors: number | string; views: number | string }>(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                count(DISTINCT session_id)::int AS visitors,
                count(*) FILTER (WHERE event_type = 1)::int AS views
           FROM website_event
          WHERE website_id = $1::uuid AND created_at > now() - interval '30 days'
          GROUP BY 1 ORDER BY 1`,
        [websiteId],
      )
      // A visit's source is where its FIRST page view came from. Clicks between
      // the site's own pages, and visits with no referrer, count as direct.
      const sources = await db.query<{ label: string; count: number | string }>(
        `SELECT label, count(*)::int AS count FROM (
           SELECT DISTINCT ON (e.session_id)
             CASE WHEN COALESCE(e.referrer_domain, '') = ''
                    OR regexp_replace(e.referrer_domain, '^www\\.', '') = regexp_replace(COALESCE(w.domain, ''), '^www\\.', '')
                  THEN 'Direct or in-app'
                  ELSE regexp_replace(e.referrer_domain, '^(l|m|lm|www)\\.', '') END AS label
           FROM website_event e JOIN website w ON w.website_id = e.website_id
           WHERE e.website_id = $1::uuid AND e.event_type = 1 AND e.created_at > now() - interval '30 days'
           ORDER BY e.session_id, e.created_at) first_views
         GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 8`,
        [websiteId],
      )
      const pages = await db.query<{ label: string; count: number | string }>(
        `SELECT url_path AS label, count(*)::int AS count FROM website_event
          WHERE website_id = $1::uuid AND event_type = 1 AND created_at > now() - interval '30 days'
          GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 8`,
        [websiteId],
      )
      const actions = await db.query<{ label: string; count: number | string }>(
        `SELECT event_name AS label, count(*)::int AS count FROM website_event
          WHERE website_id = $1::uuid AND event_type = 2 AND created_at > now() - interval '30 days'
          GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 8`,
        [websiteId],
      )

      const t = totals[0]
      const n = (v: number | string | undefined) => Number(v ?? 0)
      return {
        name: site[0].name,
        domain: site[0].domain ?? '',
        last24h: { visitors: n(t?.v1), views: n(t?.p1) },
        last7d: { visitors: n(t?.v7), views: n(t?.p7) },
        last30d: { visitors: n(t?.v30), views: n(t?.p30) },
        daily: daily.map((d) => ({ day: d.day, visitors: Number(d.visitors), views: Number(d.views) })),
        sources: toRows(sources),
        topPages: toRows(pages),
        actions: toRows(actions),
      }
    },
  }
}

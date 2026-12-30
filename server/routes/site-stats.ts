import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import {
  type SiteStats,
  type SiteOverview,
  type SiteStatsSource,
  buildSiteOverview,
  contactsBySource,
  getSiteStatsSetting,
  setSiteStatsSetting,
  siteStatsSettingSchema,
} from '../lib/site-stats'
import { OperatorsRepo } from '../repos/operators-repo'

/**
 * Site stats for the current location: website visits read from the stats
 * install, next to the location's own new contacts by source. Read-only except
 * the owner-only setting that says which website belongs to this location.
 *
 * The website id is public (it is printed in the site's tracking tag), so only
 * an owner may choose it: otherwise a member of one location could point their
 * page at another business's website and read its numbers.
 *
 * state: 'no_source' = the server has no stats database configured;
 *        'no_site'   = this location has not been given a website yet;
 *        'unavailable' = the stats database did not answer, or the website is gone;
 *        'ready'     = stats are present.
 */
const OVERVIEW_TTL_MS = 60_000

export function siteStatsRoute(deps: {
  db: Database
  siteStats?: SiteStatsSource
  /** Domains the operator expects to be tracked; any that receive no visits are listed as not tracked. */
  expectedDomains?: string[]
  /** Test seams: the clock, and the cache the overview is kept in. */
  now?: () => number
  cache?: Map<string, { at: number; value: SiteOverview }>
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const now = deps.now ?? Date.now
  let inflight: Promise<SiteOverview> | null = null
  const cache = deps.cache ?? new Map<string, { at: number; value: SiteOverview }>()

  const isOwner = async (operatorId: string | undefined) =>
    operatorId ? (await new OperatorsRepo(deps.db).getById(operatorId))?.role === 'owner' : false

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const canConfigure = await isOwner(c.get('operatorId'))
    const setting = await getSiteStatsSetting(deps.db, loc)
    const leads = await contactsBySource(deps.db, loc)

    let state: 'no_source' | 'no_site' | 'unavailable' | 'ready' = 'ready'
    let stats: SiteStats | null = null
    if (!deps.siteStats) state = 'no_source'
    else if (!setting.websiteId) state = 'no_site'
    else {
      try {
        stats = await deps.siteStats.stats(setting.websiteId)
      } catch (error) {
        console.error('site stats read failed', error instanceof Error ? error.message : error)
      }
      if (!stats) state = 'unavailable'
    }

    return c.json({ state, canConfigure, setting, stats, contactsBySource: leads })
  })

  // All websites on one page. Owner-only (it spans every business in the stats install, like the
  // picker below) and cached for a minute so reloads do not hit the stats database again.
  app.get('/overview', async (c) => {
    if (!(await isOwner(c.get('operatorId')))) {
      return c.json({ error: 'Only an owner can see every website.' }, 403)
    }
    const source = deps.siteStats
    if (!source) return c.json({ state: 'no_source', sites: [], notTracked: [] })
    const hit = cache.get('overview')
    if (hit && now() - hit.at < OVERVIEW_TTL_MS) return c.json({ state: 'ready', ...hit.value })
    try {
      // One read at a time: a second request that arrives mid-read waits for the same answer.
      inflight ??= buildSiteOverview(source, deps.expectedDomains ?? []).finally(() => {
        inflight = null
      })
      const value = await inflight
      // A read that failed for any website is shown but not kept, so the next load tries again.
      if (value.sites.every((s) => s.state !== 'unavailable')) cache.set('overview', { at: now(), value })
      return c.json({ state: 'ready', ...value })
    } catch (error) {
      console.error('site stats overview failed', error instanceof Error ? error.message : error)
      return c.json({ state: 'unavailable', sites: [], notTracked: [] })
    }
  })

  // The owner's picker: every website in the stats install.
  app.get('/sites', async (c) => {
    if (!(await isOwner(c.get('operatorId')))) {
      return c.json({ error: 'Only an owner can choose the website.' }, 403)
    }
    if (!deps.siteStats) return c.json({ sites: [] })
    try {
      return c.json({ sites: await deps.siteStats.sites() })
    } catch (error) {
      console.error('site stats list failed', error instanceof Error ? error.message : error)
      return c.json({ error: 'The stats database did not answer. Try again in a minute.' }, 502)
    }
  })

  app.put('/settings', zValidator('json', siteStatsSettingSchema), async (c) => {
    if (!(await isOwner(c.get('operatorId')))) {
      return c.json({ error: 'Only an owner can choose the website.' }, 403)
    }
    const setting = c.req.valid('json')
    await setSiteStatsSetting(deps.db, c.get('locationId'), setting)
    return c.json({ ok: true, setting })
  })

  return app
}

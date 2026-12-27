import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import {
  type SiteStats,
  type SiteStatsSource,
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
export function siteStatsRoute(deps: { db: Database; siteStats?: SiteStatsSource }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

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

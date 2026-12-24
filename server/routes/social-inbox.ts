import { zValidator } from '@hono/zod-validator'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import { metaApp } from '../lib/meta-config'
import {
  checkConnection,
  connectPage,
  disconnect,
  getConnection,
  setSwitch,
  socialInboxStatus,
  waitingPages,
} from '../lib/meta-connection'
import { MetaGraph } from '../lib/meta-graph'
import { loginUrl, redirectUri } from '../lib/meta-login'
import { OperatorsRepo } from '../repos/operators-repo'
import type { MetaRouteDeps } from './webhooks-meta'

/**
 * The Instagram & Messenger settings page (workflows/social-inbox/CONTEXT.md). Anyone on the team can see whether it
 * works; only an owner changes it. The assistant has no tool for any of it. No answer ever holds a token.
 */
export function socialInboxRoute(deps: MetaRouteDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const status = async (c: Context<AppEnv>) => c.json(await socialInboxStatus(deps.db, c.get('locationId')))

  const ownerOnly = createMiddleware<AppEnv>(async (c, next) => {
    const operator = await new OperatorsRepo(deps.db).getById(c.get('operatorId'))
    if (operator?.role !== 'owner') {
      return c.json({ error: 'Only an owner can change the Instagram and Messenger connection.' }, 403)
    }
    await next()
  })

  app.get('/', status)

  app.put('/switch', ownerOnly, zValidator('json', z.object({ on: z.boolean() })), async (c) => {
    if (!(await setSwitch(deps.db, c.get('locationId'), c.req.valid('json').on, c.get('operatorId')))) {
      return c.json({ error: 'Connect Facebook first, then turn this on.' }, 409)
    }
    return status(c)
  })

  app.post('/connect', ownerOnly, (c) => {
    const settings = metaApp()
    if (!settings) return c.json({ error: 'Facebook is not set up on this server yet.' }, 409)
    const state = { operatorId: c.get('operatorId'), locationId: c.get('locationId') }
    return c.json({ url: loginUrl(settings, redirectUri(c), state, deps.sessionSecret) })
  })

  app.post('/choose', ownerOnly, zValidator('json', z.object({ pageId: z.string().min(1) })), async (c) => {
    const loc = c.get('locationId')
    const page = (await waitingPages(deps.db, loc)).find((p) => p.id === c.req.valid('json').pageId)
    if (!page) return c.json({ error: 'That Page is no longer waiting. Press Connect Facebook again.' }, 404)
    try {
      const result = await connectPage(deps.db, new MetaGraph(deps.metaFetch), loc, page, c.get('operatorId'))
      if (result === 'taken') return c.json({ error: 'That Page is already connected to another location.' }, 409)
    } catch (err) {
      console.error('meta: connecting failed', err)
      return c.json({ error: 'Facebook did not accept that. Nothing was connected. Try again.' }, 502)
    }
    return status(c)
  })

  app.post('/check', ownerOnly, async (c) => {
    const connection = await getConnection(deps.db, c.get('locationId'))
    if (connection) await checkConnection(deps.db, new MetaGraph(deps.metaFetch), connection)
    return status(c)
  })

  app.delete('/', ownerOnly, async (c) => {
    await disconnect(deps.db, c.get('locationId'), c.get('operatorId'))
    return status(c)
  })

  return app
}

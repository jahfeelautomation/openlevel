import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie } from 'hono/cookie'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { metaApp, metaAppSecret, metaVerifyToken } from '../lib/meta-config'
import { connectPage, savePageChoices } from '../lib/meta-connection'
import { MetaGraph } from '../lib/meta-graph'
import { receiveDelivery } from '../lib/meta-inbox'
import { REQUIRED_PERMISSIONS, connectOrigin, readState, redirectUri } from '../lib/meta-login'
import { readSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import type { Notify } from '../notifications/people-alerts'
import { OperatorsRepo } from '../repos/operators-repo'

export interface MetaRouteDeps {
  db: Database
  sessionSecret: string
  /** Injectable for tests: the HTTP calls to Meta. */
  metaFetch?: typeof fetch
  notify?: Notify
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * Meta's side of the social inbox (workflows/social-inbox/CONTEXT.md), mounted at /api/public/meta.
 *
 *   GET  /webhook    Meta checks the address with the verify token
 *   POST /webhook    a delivery, trusted only by its signature over the raw bytes
 *   GET  /callback   the owner comes back from the Facebook sign-in
 */
export function metaWebhookRoute(deps: MetaRouteDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/webhook', (c) => {
    const token = metaVerifyToken()
    if (!token || !metaAppSecret()) return c.json({ error: 'not found' }, 404)
    if (c.req.query('hub.mode') !== 'subscribe' || !same(c.req.query('hub.verify_token') ?? '', token)) {
      return c.json({ error: 'forbidden' }, 403)
    }
    return c.text(c.req.query('hub.challenge') ?? '')
  })

  app.post('/webhook', bodyLimit({ maxSize: 5 * 1024 * 1024 }), async (c) => {
    const secret = metaAppSecret()
    if (!secret || !metaVerifyToken()) return c.json({ error: 'not found' }, 404)
    const raw = Buffer.from(await c.req.arrayBuffer())
    const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
    if (!same(c.req.header('x-hub-signature-256') ?? '', expected)) return c.json({ error: 'bad signature' }, 401)
    let payload: unknown
    try {
      payload = JSON.parse(raw.toString('utf8'))
    } catch {
      // Signed, so it came from Meta. Asking for it again would only bring the same thing.
      return c.json({ ok: true })
    }
    try {
      await receiveDelivery(deps.db, new MetaGraph(deps.metaFetch), payload, deps.notify)
    } catch (err) {
      // Repeats are ignored by message id, so having Meta send the whole delivery again is safe.
      console.error('meta: could not save a delivery', err)
      return c.json({ error: 'try again' }, 500)
    }
    return c.json({ ok: true })
  })

  app.get('/callback', async (c) => {
    const back = (result: string) => c.redirect(`${connectOrigin(c)}/settings/social-inbox?result=${result}`)
    const state = readState(c.req.query('state'), deps.sessionSecret)
    const bearer = c.req.header('authorization')?.replace(/^Bearer /, '')
    const session = readSession(bearer ?? getCookie(c, SESSION_COOKIE), deps.sessionSecret)
    // The same signed-in person who pressed the button, still an owner with access to that location.
    if (!state || !session || session.operatorId !== state.operatorId) return back('failed')
    const operators = new OperatorsRepo(deps.db)
    if ((await operators.getById(state.operatorId))?.role !== 'owner') return back('failed')
    if (!(await operators.hasAccess(state.operatorId, state.locationId))) return back('failed')
    if (c.req.query('error')) return back('cancelled')
    const code = c.req.query('code')
    const settings = metaApp()
    if (!code || !settings) return back('failed')
    try {
      const graph = new MetaGraph(deps.metaFetch)
      const userToken = await graph.exchangeCode(settings, code, redirectUri(c))
      const granted = await graph.grantedPermissions(userToken)
      if (!REQUIRED_PERMISSIONS.every((p) => granted.has(p))) return back('permissions')
      const pages = await graph.pages(userToken)
      const [only, another] = pages
      if (!only) return back('no_pages')
      if (another) {
        await savePageChoices(deps.db, state.locationId, pages)
        return back('choose')
      }
      return back(await connectPage(deps.db, graph, state.locationId, only, state.operatorId))
    } catch (err) {
      console.error('meta: connecting failed', err)
      return back('failed')
    }
  })

  return app
}

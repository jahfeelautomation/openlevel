import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { type RecapDeps, readRecap, writeRecap } from '../lib/contact-recap'

/** A contact's recap: reading it never asks the AI, writing it does (workflows/contact-recap/CONTEXT.md). */
export function contactRecapRoute(deps: RecapDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/:id/recap', async (c) => {
    const read = await readRecap(deps.db, c.get('locationId'), c.req.param('id'))
    return read ? c.json(read) : c.json({ error: 'not found' }, 404)
  })

  app.post('/:id/recap', async (c) => {
    const result = await writeRecap(deps, c.get('locationId'), c.req.param('id'))
    return 'recap' in result ? c.json(result) : c.json({ error: result.error }, result.status)
  })

  return app
}

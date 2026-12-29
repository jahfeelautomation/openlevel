import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { type FindFieldsDeps, findFields } from '../lib/find-fields'

/** Suggests values for a contact's empty fields and saves none of them (workflows/find-fields/CONTEXT.md). */
export function contactFindFieldsRoute(deps: FindFieldsDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  app.post('/:id/find-fields', async (c) => {
    const result = await findFields(deps, c.get('locationId'), c.req.param('id'))
    return 'fields' in result ? c.json(result) : c.json({ error: result.error }, result.status)
  })
  return app
}

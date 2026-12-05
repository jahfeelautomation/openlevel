import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { OperatorsRepo } from '../repos/operators-repo'

/**
 * The people with access to the current location, for the contact owner picker.
 * Mounted behind operatorAuth + locationAccess. Returns id and name only, never
 * email, role or password hash. Read-only; not an AI tool.
 * Contract: workflows/contact-owner/CONTEXT.md
 */
export function teamRoute(deps: { db: Database }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  app.get('/', async (c) => {
    const team = await new OperatorsRepo(deps.db).listTeam(c.get('locationId'))
    return c.json({ team })
  })
  return app
}

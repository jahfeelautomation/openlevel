import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { normalizeEmail } from '../lib/contact-match'
import { renderUnsubscribeAsk, renderUnsubscribeDone, renderUnsubscribeNotFound } from '../lib/unsubscribe-page'
import { LocationsRepo } from '../repos/locations-repo'
import { OptOutsRepo } from '../repos/opt-outs-repo'

/**
 * The unsubscribe link in campaign emails (workflows/opt-outs/CONTEXT.md). Public and unauthenticated,
 * mounted before the login boundary. The token is the campaign recipient's unguessable id, and it only
 * works with the location it was sent from.
 *
 *   GET  /:loc/:token  asks first and changes nothing, so a mail scanner that opens links unsubscribes nobody
 *   POST /:loc/:token  opts that email out: the page's button, or a mail app's one-click unsubscribe
 */
export function publicUnsubscribeRoute(deps: { db: Database }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  /** The email this link was sent to, the contact, and the business name, or null for a link we never sent. */
  async function find(loc: string, token: string) {
    const rows = await deps.db.query<{ address: string; contact_id: string | null }>(
      `SELECT r.address, r.contact_id FROM campaign_recipients r
         JOIN campaigns c ON c.id = r.campaign_id AND c.location_id = r.location_id
        WHERE r.location_id = $1 AND r.id = $2 AND c.channel = 'email' AND r.address IS NOT NULL`,
      [loc, token],
    )
    const row = rows[0]
    if (!row) return null
    const location = await new LocationsRepo(deps.db).getById(loc)
    const color = location?.branding?.color
    return {
      email: normalizeEmail(row.address),
      contactId: row.contact_id,
      business: location?.name ?? 'this business',
      brandColor: typeof color === 'string' ? color : undefined,
    }
  }

  app.get('/:loc/:token', async (c) => {
    const found = await find(c.req.param('loc'), c.req.param('token'))
    if (!found) return c.html(renderUnsubscribeNotFound(), 404)
    const already = await new OptOutsRepo(deps.db, c.req.param('loc')).find('email', found.email)
    if (already) return c.html(renderUnsubscribeDone(found))
    return c.html(renderUnsubscribeAsk(found))
  })

  app.post('/:loc/:token', async (c) => {
    const loc = c.req.param('loc')
    const found = await find(loc, c.req.param('token'))
    if (!found) return c.html(renderUnsubscribeNotFound(), 404)
    await new OptOutsRepo(deps.db, loc).optOut('email', found.email, found.contactId, { type: 'contact', via: 'link' })
    return c.html(renderUnsubscribeDone(found))
  })

  return app
}

import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppEnv } from '../app-env'
import type { RecapDeps } from '../lib/contact-recap'
import { pictureType } from '../lib/picture'
import { CARD_LIMIT, readCard } from '../lib/read-card'

/** A photo of a business card, read for a person to check. Saves nothing (workflows/card-scan/CONTEXT.md). */
export function contactCardRoute(deps: RecapDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.post(
    '/card',
    bodyLimit({ maxSize: CARD_LIMIT, onError: (c) => c.json({ error: 'That photo is too big. Try taking it again.' }, 413) }),
    async (c) => {
      const photo = new Uint8Array(await c.req.arrayBuffer())
      const type = pictureType(photo)
      if (type !== 'image/jpeg' && type !== 'image/png') return c.json({ error: 'Only JPEG and PNG photos can be read.' }, 415)
      const result = await readCard(deps, c.get('locationId'), type, photo)
      return 'card' in result ? c.json(result) : c.json({ error: result.error }, result.status)
    },
  )

  return app
}

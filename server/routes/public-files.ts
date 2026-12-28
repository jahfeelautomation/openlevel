import { Hono } from 'hono'
import type { Database } from '../db/database'
import { pictureResponse } from '../lib/picture'
import { noFile } from '../lib/twilio-file'
import { pictureByToken } from '../repos/message-files-repo'

/** Where Twilio picks up a photo staff are texting. The long random link is the only key, and it lasts a day. */
export function publicFilesRoute(deps: { db: Database }): Hono {
  const app = new Hono()
  app.get('/:token', async (c) => {
    const picture = await pictureByToken(deps.db, c.req.param('token'))
    return picture ? pictureResponse(picture) : noFile()
  })
  return app
}

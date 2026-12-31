import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { claimQueued, listQueued, recordRelayResult } from '../lib/ig-relay'
import type { PushSender } from '../notifications/expo-push'
import { OperatorsRepo } from '../repos/operators-repo'

export interface IgRelayDeps {
  db: Database
  push?: PushSender
}

const resultSchema = z.object({
  outcome: z.enum(['sent', 'failed', 'uncertain']),
  /** What Bryan reads under the reply when it was not sent or not confirmed. */
  reason: z.string().trim().max(500).nullable().optional(),
  /** Beeper's id for the sent message, so the next import does not show it twice. */
  beeperMessageId: z.string().trim().min(1).max(300).nullable().optional(),
})

/**
 * The relay's side of Instagram replies (workflows/ig-reply-relay/CONTEXT.md). Only the agents login may use it,
 * and it can only list, claim and report replies a person queued: nothing here can make a reply.
 */
export function igRelayRoute(deps: IgRelayDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.use('*', createMiddleware<AppEnv>(async (c, next) => {
    const operator = await new OperatorsRepo(deps.db).getById(c.get('operatorId'))
    if (operator?.role !== 'agent') return c.json({ error: 'Only the relay login can use this.' }, 403)
    await next()
  }))

  app.get('/queued', async (c) => c.json({ queued: await listQueued(deps.db, c.get('locationId')) }))

  app.post('/:messageId/claim', async (c) => {
    const claimed = await claimQueued(deps.db, c.get('locationId'), c.req.param('messageId'))
    if (!claimed) return c.json({ error: 'This reply is not waiting to be sent.' }, 409)
    return c.json({ ok: true, message: claimed })
  })

  app.post('/:messageId/result', zValidator('json', resultSchema), async (c) => {
    const loc = c.get('locationId')
    const { outcome, reason, beeperMessageId } = c.req.valid('json')
    const message = await recordRelayResult(deps.db, loc, c.req.param('messageId'), {
      outcome,
      reason: outcome === 'sent' ? null : reason || null,
      beeperMessageId: beeperMessageId ?? null,
    })
    if (!message) return c.json({ error: 'This reply is not being sent, so nothing was changed.' }, 409)
    // Alerts were marked dealt with when the person pressed Send (routes/conversations.ts), so a customer who wrote
    // again while the reply waited still shows as waiting.
    return c.json({ ok: true, message })
  })

  return app
}

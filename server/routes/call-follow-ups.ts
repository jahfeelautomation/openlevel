import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { type FieldValue, valueFor } from '../lib/said-fields'
import { CallFollowUpsRepo } from '../repos/call-follow-ups-repo'

const DECIDED = 'This one was already decided, or a newer suggestion took its place.'
const words = (most: number) => z.string().trim().max(most).nullish().transform((v) => v || null)
const approveSchema = z.object({
  note: words(5000),
  nextStep: words(200),
  dueAt: z.string().datetime({ offset: true }).nullish().transform((v) => v ?? null),
  /** What to put in the suggested fields, by key. A field left out stays as it is. */
  fields: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean()])).default({}),
})

/** Notes, next steps and field values suggested from calls and messages: a person approves or dismisses each (workflows/call-follow-up/CONTEXT.md). */
export function callFollowUpsRoute(deps: { db: Database }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/waiting', async (c) => c.json({ followUps: await new CallFollowUpsRepo(deps.db, c.get('locationId')).waiting() }))

  app.post('/:id/approve', zValidator('json', approveSchema), async (c) => {
    const { note, nextStep, dueAt, fields } = c.req.valid('json')
    if (!note && !nextStep && !Object.keys(fields).length) return c.json({ error: 'Keep a note, a next step or a field, or dismiss this.' }, 400)
    const repo = new CallFollowUpsRepo(deps.db, c.get('locationId'))
    const id = c.req.param('id')
    const suggested = await repo.suggestedFields(id)
    if (!suggested) return c.json({ error: 'not found' }, 404)
    const kept: Record<string, FieldValue> = {}
    for (const [key, value] of Object.entries(fields)) {
      const field = suggested.find((f) => f.key === key)
      if (!field) return c.json({ error: 'One of these fields is gone. Reload the page.' }, 400)
      const fits = valueFor(field, value)
      if (fits === null) return c.json({ error: `Check the value for ${field.label}.` }, 400)
      kept[key] = fits
    }
    if (await repo.approve(id, c.get('operatorId'), { note, nextStep, dueAt: nextStep && dueAt, fields: kept })) return c.json({ ok: true })
    return c.json({ error: DECIDED }, 409)
  })

  app.post('/:id/dismiss', async (c) => {
    const repo = new CallFollowUpsRepo(deps.db, c.get('locationId'))
    const id = c.req.param('id')
    if (await repo.dismiss(id, c.get('operatorId'))) return c.json({ ok: true })
    return (await repo.exists(id)) ? c.json({ error: DECIDED }, 409) : c.json({ error: 'not found' }, 404)
  })

  return app
}

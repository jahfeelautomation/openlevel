import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { tagAddedEvent } from '../lib/event-key'
import { type Notify, tellAssigned, tellAssignedMany } from '../notifications/people-alerts'
import { ContactBulkRepo } from '../repos/contact-bulk-repo'
import { OperatorsRepo } from '../repos/operators-repo'

const ids = z.array(z.string().min(1)).min(1).max(500)
const tag = z.string().trim().min(1)
const bulkSchema = z.discriminatedUnion('action', [
  z.object({ ids, action: z.literal('tag'), tag }),
  z.object({ ids, action: z.literal('untag'), tag }),
  z.object({ ids, action: z.literal('owner'), ownerId: z.string().min(1).nullable() }),
  z.object({ ids, action: z.literal('archive') }),
  z.object({ ids, action: z.literal('restore') }),
])

/** One change to up to 500 contacts at once. Contract: workflows/contact-bulk/CONTEXT.md */
export function contactBulkRoute(deps: { db: Database; dispatch?: WorkflowDispatch; notify?: Notify }) {
  return new Hono<AppEnv>().post('/', zValidator('json', bulkSchema), async (c) => {
    const loc = c.get('locationId')
    const by = c.get('operatorId')
    const { ids: picked, ...change } = c.req.valid('json')
    const ownerId = change.action === 'owner' ? change.ownerId : null
    if (ownerId && !(await new OperatorsRepo(deps.db).hasAccess(ownerId, loc))) {
      return c.json({ error: 'Pick someone on this team.' }, 400)
    }

    const { changed, unchanged, missing } = await new ContactBulkRepo(deps.db, loc).change(picked, change)

    if (change.action === 'tag') {
      for (const { id, addId } of changed) {
        await deps.dispatch?.({ ...tagAddedEvent(loc, id, change.tag, addId), actorId: by })
      }
    }
    // One alert for the batch. A single contact gets the usual one, which opens that contact.
    const [first] = changed
    if (ownerId && first) {
      if (changed.length === 1) await tellAssigned(deps, { what: 'contact', loc, id: first.id, to: ownerId, by })
      else await tellAssignedMany(deps, { loc, count: changed.length, to: ownerId, by })
    }
    return c.json({ ok: true, changed: changed.length, unchanged, missing })
  })
}

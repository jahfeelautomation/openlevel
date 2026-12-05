import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { type ListFilter, listFilterSchema, readListFilter } from '../lib/contact-list-filter'
import { ContactListsRepo, type ContactListRow, LIST_GONE, type ListUsers } from '../repos/contact-lists-repo'
import { OperatorsRepo } from '../repos/operators-repo'
import { PipelinesRepo } from '../repos/pipelines-repo'

/**
 * Saved contact lists for the current location (workflows/contact-lists/CONTEXT.md). Mounted
 * behind operatorAuth + locationAccess. A person builds and names a list; no AI. Nothing here
 * sends anything: campaigns and automations use a list, and they say who would get what.
 */

const name = z.string().trim().min(1).max(80)
const createSchema = z.object({ name, filter: listFilterSchema })
const patchSchema = z
  .object({ name: name.optional(), filter: listFilterSchema.optional() })
  .refine((v) => v.name !== undefined || v.filter !== undefined, { message: 'at least one field is required' })
const previewSchema = z.object({ filter: listFilterSchema })

/** The most members a list page or a preview shows. Campaigns have their own cap. */
const SHOW_MAX = 1000
const NAME_TAKEN = 'You already have a list with that name.'

/** A plain sentence naming what still uses a list, for the refusal when deleting it. */
export function usedBySentence(users: ListUsers): string {
  const names = [
    ...users.campaigns.map((c) => `campaign "${c.name}"`),
    ...users.workflows.map((w) => `automation "${w.name}"`),
  ]
  return `This list is still used by ${names.join(', ')}. Change ${names.length === 1 ? 'it' : 'them'} to another audience first.`
}

/** The owner and stage a filter names must belong to this location. */
async function checkFilterRefs(db: Database, loc: string, filter: ListFilter): Promise<string | null> {
  if (filter.ownerId && !(await new OperatorsRepo(db).hasAccess(filter.ownerId, loc))) {
    return 'That owner is not on this team.'
  }
  if (filter.stageId && !(await new PipelinesRepo(db, loc).getStage(filter.stageId))) {
    return 'That pipeline stage is not in this location.'
  }
  return null
}

export function contactListsRoute(deps: { db: Database; now?: () => Date }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const now = () => deps.now?.() ?? new Date()

  // Every list with how many contacts it matches right now. An unreadable list says so.
  app.get('/', async (c) => {
    const repo = new ContactListsRepo(deps.db, c.get('locationId'))
    const at = now()
    const lists = await Promise.all(
      (await repo.list()).map(async (l) => {
        const read = readListFilter(l.filter)
        return { ...view(l), count: read.ok ? await repo.count(read.filter, at) : null, readable: read.ok }
      }),
    )
    return c.json({ lists })
  })

  // How many contacts a filter would match, and the first few, before it is saved.
  app.post('/preview', zValidator('json', previewSchema), async (c) => {
    const loc = c.get('locationId')
    const { filter } = c.req.valid('json')
    const bad = await checkFilterRefs(deps.db, loc, filter)
    if (bad) return c.json({ error: bad }, 400)
    const repo = new ContactListsRepo(deps.db, loc)
    const at = now()
    const [count, sample] = await Promise.all([repo.count(filter, at), repo.matching(filter, at, 5)])
    return c.json({ count, sample: sample.map((s) => ({ id: s.id, name: s.name })) })
  })

  app.post('/', zValidator('json', createSchema), async (c) => {
    const loc = c.get('locationId')
    const { name, filter } = c.req.valid('json')
    const bad = await checkFilterRefs(deps.db, loc, filter)
    if (bad) return c.json({ error: bad }, 400)
    const list = await new ContactListsRepo(deps.db, loc).create({ name, filter, createdBy: c.get('operatorId') ?? null })
    if (!list) return c.json({ error: NAME_TAKEN }, 409)
    return c.json({ list: view(list) }, 201)
  })

  app.patch('/:id', zValidator('json', patchSchema), async (c) => {
    const loc = c.get('locationId')
    const patch = c.req.valid('json')
    if (patch.filter) {
      const bad = await checkFilterRefs(deps.db, loc, patch.filter)
      if (bad) return c.json({ error: bad }, 400)
    }
    const list = await new ContactListsRepo(deps.db, loc).update(c.req.param('id'), patch)
    if (list === 'name_taken') return c.json({ error: NAME_TAKEN }, 409)
    if (!list) return c.json({ error: 'not found' }, 404)
    return c.json({ list: view(list) })
  })

  // Deleting a list a draft campaign or any automation still uses is refused, naming them.
  app.delete('/:id', async (c) => {
    const repo = new ContactListsRepo(deps.db, c.get('locationId'))
    const id = c.req.param('id')
    if (!(await repo.get(id))) return c.json({ error: 'not found' }, 404)
    const out = await repo.delete(id)
    if (!out.deleted) return c.json({ error: usedBySentence(out.usedBy), usedBy: out.usedBy }, 409)
    return c.json({ ok: true })
  })

  // Who is in a list right now: the ids the Contacts page shows. Worked out here, never in the browser.
  app.get('/:id/contacts', async (c) => {
    const repo = new ContactListsRepo(deps.db, c.get('locationId'))
    const at = now()
    const members = await repo.members(c.req.param('id'), at, SHOW_MAX)
    if (!members.ok) return c.json({ error: members.reason }, members.reason === LIST_GONE ? 404 : 409)
    const read = readListFilter(members.list.filter)
    const count = read.ok ? await repo.count(read.filter, at) : 0
    return c.json({ list: view(members.list), count, contactIds: members.contacts.map((m) => m.id) })
  })

  return app
}

function view(l: ContactListRow) {
  return { id: l.id, name: l.name, filter: l.filter, createdAt: l.created_at, updatedAt: l.updated_at }
}

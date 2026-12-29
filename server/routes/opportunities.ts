import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { dealStageEvent, dealStatusEvent, eventKey } from '../lib/event-key'
import { OpportunitiesRepo } from '../repos/opportunities-repo'
import { QUIET_DAYS } from '../repos/quiet-since'
import { PipelinesRepo } from '../repos/pipelines-repo'
import { assigneeBefore, type Notify, tellAssigned } from '../notifications/people-alerts'

/** A deal may only point at a contact in its own location. */
const CONTACT_NOT_HERE = "That contact isn't in this location. Nothing was changed."
/** The board can reach this when someone else deletes a stage while it is open. */
const STAGE_GONE = "That stage isn't in this pipeline anymore. Nothing was changed."

const createSchema = z.object({
  pipelineId: z.string().min(1),
  stageId: z.string().min(1),
  name: z.string().min(1),
  contactId: z.string().nullable().optional(),
  valueCents: z.number().int().nonnegative().optional(),
  source: z.string().nullable().optional(),
  assignee: z.string().nullable().optional(),
})

const patchSchema = z.object({
  stageId: z.string().min(1).optional(),
  status: z.enum(['open', 'won', 'lost', 'abandoned']).optional(),
  // Why it was lost, only with status 'lost'. Blank saves no reason. Contract: workflows/deal-lost-reason/CONTEXT.md
  lostReason: z.string().max(300).nullable().optional(),
  name: z.string().min(1).optional(),
  valueCents: z.number().int().nonnegative().optional(),
  contactId: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  assignee: z.string().nullable().optional(),
})

/**
 * Opportunities + pipelines for the current location. Mounted behind
 * operatorAuth + locationAccess. The kanban board reads GET /pipelines (stages
 * nested) and GET /?pipelineId=; drag-drop PATCHes {stageId}; won/lost PATCHes
 * {status}. `/pipelines` is registered before `/:id` so it isn't matched as one.
 */
export function opportunitiesRoute(deps: {
  db: Database
  /** Fired after a new opportunity so live workflows can enroll the contact. */
  dispatch?: WorkflowDispatch
  notify?: Notify
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/pipelines', async (c) => {
    const loc = c.get('locationId')
    const pipelines = await new PipelinesRepo(deps.db, loc).listWithStages()
    return c.json({ pipelines })
  })

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const pipelineId = c.req.query('pipelineId')
    if (!pipelineId) return c.json({ error: 'pipelineId is required' }, 400)
    const opportunities = await new OpportunitiesRepo(deps.db, loc).listByPipeline(pipelineId)
    return c.json({ opportunities })
  })

  app.post('/', zValidator('json', createSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    // A new card may only reference a pipeline and stage that belong to this
    // location, and the stage must belong to that pipeline. Both lookups are
    // location-scoped, so a foreign id resolves to undefined and is rejected
    // rather than landing a card under another tenant's pipeline.
    const pipelines = new PipelinesRepo(deps.db, loc)
    const pipeline = await pipelines.get(input.pipelineId)
    const stage = await pipelines.getStage(input.stageId)
    if (!pipeline || !stage || stage.pipeline_id !== pipeline.id) {
      return c.json({ error: STAGE_GONE }, 400)
    }
    const opportunity = await new OpportunitiesRepo(deps.db, loc).create(input)
    if (!opportunity) return c.json({ error: CONTACT_NOT_HERE }, 400)
    await deps.dispatch?.({
      locationId: loc,
      triggerType: 'opportunity_created',
      contactId: opportunity.contact_id ?? null,
      eventKey: eventKey('opportunity_created', 'opportunity', opportunity.id),
      actorId: c.get('operatorId'),
    })
    await tellAssigned(deps, { what: 'deal', loc, id: opportunity.id, to: input.assignee, by: c.get('operatorId') })
    return c.json({ ok: true, opportunity }, 201)
  })

  app.patch('/:id', zValidator('json', patchSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const body = c.req.valid('json')

    // Each kind of change is saved separately, so a mixed request is refused
    // before anything is read or saved. Compare with undefined: null clears a
    // field, so it counts as a change.
    const { stageId, status, lostReason, ...details } = body
    if (lostReason !== undefined && status !== 'lost') {
      return c.json({ error: 'A reason can only be given when a deal is marked lost. Nothing was changed.' }, 400)
    }
    const kinds = [
      stageId !== undefined,
      status !== undefined,
      Object.values(details).some((value) => value !== undefined),
    ].filter(Boolean).length
    if (kinds === 0) return c.json({ error: 'There was nothing to change.' }, 400)
    if (kinds > 1) {
      return c.json(
        {
          error:
            'one kind of change per request: stageId, or status, or details (name, valueCents, contactId, source, assignee). Nothing was changed.',
        },
        400,
      )
    }

    const repo = new OpportunitiesRepo(deps.db, loc)
    let opportunity
    if (body.stageId !== undefined) {
      // The card stays in its own pipeline; a move may only target a stage that
      // is in this location AND belongs to that same pipeline. This blocks both
      // a foreign stage id and a sideways move into another pipeline's column.
      const existing = await repo.get(id)
      if (!existing) return c.json({ error: 'not found' }, 404)
      const stage = await new PipelinesRepo(deps.db, loc).getStage(body.stageId)
      if (!stage || stage.pipeline_id !== existing.pipeline_id) {
        return c.json({ error: STAGE_GONE }, 400)
      }
      const moved = await repo.moveReporting(id, body.stageId, 'manual')
      opportunity = moved.opportunity
      // Only a move into a different stage starts the "Deal moved to a stage" automations.
      if (moved.opportunity && moved.moveId) {
        await deps.dispatch?.({ ...dealStageEvent(loc, moved.opportunity, moved.moveId), actorId: c.get('operatorId') })
      }
    } else if (body.status !== undefined) {
      const changed = await repo.setStatusReporting(id, body.status, 'manual', lostReason?.trim() || null)
      opportunity = changed.opportunity
      // Only a change to a different status starts the "Deal status changed" automations.
      if (changed.opportunity && changed.changeId) {
        await deps.dispatch?.({ ...dealStatusEvent(loc, changed.opportunity, changed.changeId), actorId: c.get('operatorId') })
      }
    } else {
      const before = await assigneeBefore(deps, 'deal', loc, id)
      opportunity = await repo.update(id, {
        name: body.name,
        valueCents: body.valueCents,
        contactId: body.contactId,
        source: body.source,
        assignee: body.assignee,
      })
      if (opportunity) {
        await tellAssigned(deps, { what: 'deal', loc, id, to: body.assignee, before, by: c.get('operatorId') })
      }
      // Nothing saved: either the deal isn't here, or the new contact isn't.
      if (!opportunity && typeof body.contactId === 'string' && (await repo.get(id))) {
        return c.json({ error: CONTACT_NOT_HERE }, 400)
      }
    }
    if (!opportunity) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, opportunity })
  })

  // This location's lost deals counted by reason, most common first. Reasons that differ only in letter case or
  // spaces count together. Contract: workflows/deal-lost-reason/CONTEXT.md
  app.get('/lost-reasons', async (c) => {
    const reasons = await new OpportunitiesRepo(deps.db, c.get('locationId')).lostReasons()
    return c.json({ reasons })
  })

  // Open deals nobody has been in touch about. Contract: workflows/quiet-deals/CONTEXT.md
  app.get('/quiet', async (c) => {
    const deals = await new OpportunitiesRepo(deps.db, c.get('locationId')).quiet()
    return c.json({ deals, days: QUIET_DAYS })
  })

  app.get('/:id', async (c) => {
    const loc = c.get('locationId')
    const opportunity = await new OpportunitiesRepo(deps.db, loc).get(c.req.param('id'))
    if (!opportunity) return c.json({ error: 'not found' }, 404)
    return c.json({ opportunity })
  })

  return app
}

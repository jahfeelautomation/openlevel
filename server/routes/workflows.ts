import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { previewWorkflow, runWorkflow as realRunWorkflow } from '../jobs/workflow-runner'
import { ACTION_TYPES, TRIGGER_TYPES } from '../lib/automation-vocab'
import { automationSending } from '../lib/sending/automation-send'
import { ContactListsRepo } from '../repos/contact-lists-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import { OperatorsRepo } from '../repos/operators-repo'
import { PipelinesRepo } from '../repos/pipelines-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowRunsRepo } from '../repos/workflow-runs-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'

const configSchema = z.record(z.string(), z.unknown())

const createWorkflowSchema = z.object({
  name: z.string().min(1),
  triggerType: z.enum(TRIGGER_TYPES),
  triggerConfig: configSchema.optional(),
})

const NEEDS_TAG = 'Pick the tag that starts this automation.'
const NEEDS_STAGE = 'Pick the stage that starts this automation.'
const NEEDS_LIST = 'That saved list is not in this location.'
const NEEDS_STATUS = 'Pick the deal status that starts this automation.'
const DEAL_STATUSES = ['open', 'won', 'lost', 'abandoned']
const NEEDS_STEP_STAGE = 'Pick a stage for each Move a deal step.'
const NEEDS_STEP_PERSON = 'Pick someone on this team for each Assign someone step.'

const NEEDS_STEP_ALERT = 'Write a message and pick who gets it, from this team, for each Alert the team step.'

/** Every "Alert the team" step needs a message and someone here to get it. */
async function stepAlertsOk(db: Database, loc: string, actions: { type: string; config?: Record<string, unknown> }[]) {
  const operators = new OperatorsRepo(db)
  for (const a of actions) {
    if (a.type !== 'notify_team') continue
    const message = typeof a.config?.message === 'string' ? a.config.message.trim() : ''
    const to = typeof a.config?.to === 'string' ? a.config.to : ''
    if (!message || !to) return false
    if (to !== 'everyone' && to !== 'owner' && !(await operators.hasAccess(to, loc))) return false
  }
  return true
}

/** Every "Assign someone" step must name a person with access to this location. */
async function stepPeopleOk(db: Database, loc: string, actions: { type: string; config?: Record<string, unknown> }[]) {
  const operators = new OperatorsRepo(db)
  for (const a of actions) {
    if (a.type !== 'assign_owner') continue
    const operatorId = typeof a.config?.operatorId === 'string' ? a.config.operatorId : ''
    if (!operatorId || !(await operators.hasAccess(operatorId, loc))) return false
  }
  return true
}

/** Every "Move a deal" step must name a stage in this location. */
async function stepStagesOk(db: Database, loc: string, actions: { type: string; config?: Record<string, unknown> }[]) {
  const pipelines = new PipelinesRepo(db, loc)
  for (const a of actions) {
    if (a.type !== 'move_deal') continue
    const stageId = typeof a.config?.stageId === 'string' ? a.config.stageId : ''
    if (!stageId || !(await pipelines.getStage(stageId))) return false
  }
  return true
}

/**
 * A "Tag added" automation must name its tag, and a "Deal moved to a stage" automation
 * a stage in this location. Returns the config to save (the tag trimmed), or the
 * reason it can't be saved. Other triggers pass through.
 */
async function checkTriggerConfig(
  db: Database,
  loc: string,
  triggerType: string,
  rawConfig: Record<string, unknown> | undefined,
): Promise<{ config: Record<string, unknown> } | { error: string }> {
  // Any trigger may be limited to the contacts in a saved list (workflows/contact-lists). The list
  // must be in this location; an empty value means no limit and is not saved.
  let config = rawConfig
  if (config && 'listId' in config) {
    const { listId, ...rest } = config
    if (listId === null || listId === '' || listId === undefined) config = rest
    else if (typeof listId !== 'string' || !(await new ContactListsRepo(db, loc).get(listId))) return { error: NEEDS_LIST }
  }
  if (triggerType === 'tag_added') {
    const tag = typeof config?.tag === 'string' ? config.tag.trim() : ''
    return tag ? { config: { ...config, tag } } : { error: NEEDS_TAG }
  }
  if (triggerType === 'deal_stage_changed') {
    const stageId = typeof config?.stageId === 'string' ? config.stageId : ''
    const stage = stageId ? await new PipelinesRepo(db, loc).getStage(stageId) : undefined
    return stage ? { config: { ...config, stageId } } : { error: NEEDS_STAGE }
  }
  if (triggerType === 'deal_status_changed') {
    const status = typeof config?.status === 'string' ? config.status : ''
    return DEAL_STATUSES.includes(status) ? { config: { ...config, status } } : { error: NEEDS_STATUS }
  }
  return { config: config ?? {} }
}

/**
 * For a dry run: whether an automation limited to a saved list would start for this contact, the
 * same check the dispatcher makes. null when the automation has no list.
 */
async function listNotice(
  db: Database,
  loc: string,
  config: Record<string, unknown> | undefined,
  contactId: string | null,
): Promise<string | null> {
  const listId = config?.listId
  if (listId === undefined || listId === null) return null
  if (typeof listId !== 'string') return 'Its saved list cannot be read, so this automation would not start for anyone.'
  const repo = new ContactListsRepo(db, loc)
  const list = await repo.get(listId)
  if (!list) return 'Its saved list no longer exists, so this automation would not start for anyone.'
  if (!contactId) return `It starts only for contacts in the list "${list.name}".`
  const out = await repo.hasMember(listId, contactId, new Date())
  if (!out.ok) return `${out.reason} This automation would not start for anyone.`
  return out.member
    ? `They are in the list "${list.name}", so it would start for them.`
    : `They are not in the list "${list.name}" right now, so this automation would not start for them.`
}

const patchWorkflowSchema = z
  .object({
    name: z.string().min(1).optional(),
    status: z.enum(['draft', 'live']).optional(),
    triggerType: z.enum(TRIGGER_TYPES).optional(),
    triggerConfig: configSchema.optional(),
  })
  // Reject an empty patch so "no fields" is a 400 (bad request), distinct from
  // a 404 when the workflow genuinely doesn't exist.
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' })

const actionsSchema = z.object({
  actions: z.array(
    z.object({
      type: z.enum(ACTION_TYPES),
      config: configSchema.optional(),
    }),
  ),
})

// A dry run or manual test run is for one contact. contactId is optional/null so
// either works without one (contact-dependent steps then skip honestly).
const runSchema = z.object({ contactId: z.string().min(1).nullable().optional() })

/**
 * Automation workflows for the current location. Mounted behind operatorAuth +
 * locationAccess. Covers the builder layer (define a workflow, toggle draft/live,
 * replace its ordered step list) plus execution: POST /:id/preview is a dry run
 * that changes nothing, POST /:id/run enrolls one contact through the engine and
 * makes real changes (works on a draft too — it's a manual test), and
 * GET /:id/runs returns the honest execution history. The runner is injectable
 * so tests can stub it; prod uses the real engine.
 */
export function workflowsRoute(deps: {
  db: Database
  runWorkflow?: typeof realRunWorkflow
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const runWorkflow = deps.runWorkflow ?? realRunWorkflow

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const workflows = await new WorkflowsRepo(deps.db, loc).list()
    return c.json({ workflows })
  })

  app.post('/', zValidator('json', createWorkflowSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const checked = await checkTriggerConfig(deps.db, loc, input.triggerType, input.triggerConfig)
    if ('error' in checked) return c.json({ error: checked.error }, 400)
    const workflow = await new WorkflowsRepo(deps.db, loc).create({ ...input, triggerConfig: checked.config })
    return c.json({ ok: true, workflow }, 201)
  })

  app.get('/:id', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const workflow = await new WorkflowsRepo(deps.db, loc).get(id)
    if (!workflow) return c.json({ error: 'not found' }, 404)
    const actions = await new WorkflowActionsRepo(deps.db, loc).listByWorkflow(id)
    return c.json({ workflow, actions })
  })

  app.patch('/:id', zValidator('json', patchWorkflowSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const patch = c.req.valid('json')
    const repo = new WorkflowsRepo(deps.db, loc)
    if (patch.triggerType !== undefined || patch.triggerConfig !== undefined) {
      const current = await repo.get(id)
      if (!current) return c.json({ error: 'not found' }, 404)
      const checked = await checkTriggerConfig(
        deps.db,
        loc,
        patch.triggerType ?? current.trigger_type,
        patch.triggerConfig ?? current.trigger_config,
      )
      if ('error' in checked) return c.json({ error: checked.error }, 400)
      if (patch.triggerConfig !== undefined) patch.triggerConfig = checked.config
    }
    const workflow = await repo.update(id, patch)
    if (!workflow) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, workflow })
  })

  app.put('/:id/actions', zValidator('json', actionsSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const workflow = await new WorkflowsRepo(deps.db, loc).get(id)
    if (!workflow) return c.json({ error: 'not found' }, 404)
    const steps = c.req.valid('json').actions
    if (!(await stepStagesOk(deps.db, loc, steps))) return c.json({ error: NEEDS_STEP_STAGE }, 400)
    if (!(await stepPeopleOk(deps.db, loc, steps))) return c.json({ error: NEEDS_STEP_PERSON }, 400)
    if (!(await stepAlertsOk(deps.db, loc, steps))) return c.json({ error: NEEDS_STEP_ALERT }, 400)
    const actions = await new WorkflowActionsRepo(deps.db, loc).replaceAll(id, steps)
    return c.json({ ok: true, actions })
  })

  // Dry run: show what each saved step would do for a contact. Only reads. Kept
  // apart from /run so leaving out an option can never start a real run.
  app.post('/:id/preview', zValidator('json', runSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const workflow = await new WorkflowsRepo(deps.db, loc).get(id)
    if (!workflow) return c.json({ error: 'not found' }, 404)

    const { contactId } = c.req.valid('json')
    const contact = contactId ? await new ContactsRepo(deps.db, loc).get(contactId) : null
    if (contact === undefined) return c.json({ error: 'contact not found' }, 404)

    const steps = await previewWorkflow(deps.db, { locationId: loc, workflowId: id, contact })
    return c.json({
      steps,
      listNotice: await listNotice(deps.db, loc, workflow.trigger_config, contact?.id ?? null),
      sending: (await automationSending(deps.db, loc)).on,
    })
  })

  // Manual test run: enroll a contact through the engine now, with real changes,
  // regardless of the workflow's draft/live status. Returns the run record (status reflects reality —
  // a `wait` step leaves it `waiting`).
  app.post('/:id/run', zValidator('json', runSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const workflow = await new WorkflowsRepo(deps.db, loc).get(id)
    if (!workflow) return c.json({ error: 'not found' }, 404)

    const run = await runWorkflow(
      { db: deps.db },
      {
        locationId: loc,
        workflowId: id,
        contactId: c.req.valid('json').contactId ?? null,
        triggerType: workflow.trigger_type,
      },
    )
    return c.json({ ok: true, run }, 201)
  })

  // Execution history for one workflow, newest first.
  app.get('/:id/runs', async (c) => {
    const loc = c.get('locationId')
    const runs = await new WorkflowRunsRepo(deps.db, loc).listByWorkflow(c.req.param('id'))
    return c.json({ runs })
  })

  return app
}

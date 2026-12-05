import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { renderTemplate } from '../lib/merge-fields'
import { type Contact, ContactsRepo } from '../repos/contacts-repo'
import { CustomValuesRepo } from '../repos/custom-values-repo'
import { PipelinesRepo } from '../repos/pipelines-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import {
  type ClaimedRun,
  type LoggedMessage,
  type RunAction,
  type RunClaim,
  type StepEffect,
  type WorkflowRun,
  type WorkflowRunStep,
  WorkflowRunsRepo,
  claimDueRun,
} from '../repos/workflow-runs-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'

export interface WorkflowRunPayload {
  locationId: string
  workflowId: string
  contactId: string | null
  triggerType: string
}

export interface WorkflowRunnerDeps {
  db: Database
  /** The clock. Tests pass their own so a 30-minute wait takes no time. */
  now?: () => Date
}

/** Tries a step gets, counting ones where the worker died, before its run fails. */
export const MAX_ATTEMPTS = 5

/** How long a worker owns a run without saving a step. After that it is presumed
 *  dead and another worker may take over. Every saved step renews it. */
const CLAIM_MS = 5 * 60_000

const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 4 * 60_000
const DAY_MS = 24 * 60 * 60_000

/** Translate a wait step's config into milliseconds. Sums any supported units;
 *  ignores zero/negative/non-numeric values so a delay is never negative. */
export function waitMs(config: Record<string, unknown>): number {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const secs = n(config.seconds) + n(config.minutes) * 60 + n(config.hours) * 3600 + n(config.days) * 86_400
  return secs * 1000
}

/** A wait's length in words, such as "2 days 1 hour". Empty if no time is set. */
function waitLength(config: Record<string, unknown>): string {
  const units: [string, unknown][] = [
    ['day', config.days],
    ['hour', config.hours],
    ['minute', config.minutes],
    ['second', config.seconds],
  ]
  return units
    .filter(([, v]) => typeof v === 'number' && v > 0)
    .map(([label, v]) => `${v as number} ${label}${(v as number) === 1 ? '' : 's'}`)
    .join(' ')
}

/**
 * Work out one action's result row and the change it makes, without making it:
 * the repo saves both together. Effects are real where we can be honest about
 * them: add_tag and remove_tag change the contact; create_task adds an open task for the
 * contact; move_deal moves the contact's one open deal in the stage's pipeline; assign_owner makes a
 * person on this location's team the contact's owner; send_sms/send_email render the body with
 * merge fields and log an activity event (wiring these to a live SMS/email
 * carrier is a later integration, so we never claim "delivered"). A missing
 * contact or empty config yields a `skipped` step rather than a failure.
 */
function planAction(
  action: RunAction,
  contact: Contact | null,
  position: number,
  customValues: Record<string, string>,
  at: Date,
  deal: DealFacts | null = null,
  owner: OwnerFacts | null = null,
): { step: WorkflowRunStep; effect: StepEffect | null } {
  const base = { position, type: action.type }
  const skip = (detail: string) => ({ step: { ...base, status: 'skipped' as const, detail }, effect: null })

  switch (action.type) {
    case 'add_tag': {
      const tag = typeof action.config.tag === 'string' ? action.config.tag.trim() : ''
      if (!tag) return skip('No tag configured')
      if (!contact) return skip('No contact to tag')
      return {
        step: { ...base, status: 'done', detail: `Added tag "${tag}"` },
        effect: { kind: 'add_tag', contactId: contact.id, tag },
      }
    }
    case 'remove_tag': {
      const tag = typeof action.config.tag === 'string' ? action.config.tag.trim() : ''
      if (!tag) return skip('No tag configured')
      if (!contact) return skip('No contact to remove the tag from')
      // The removal is saved either way, so a tag added since the contact was read still comes off.
      const had = (contact.tags ?? []).includes(tag)
      return {
        step: { ...base, status: 'done', detail: had ? `Removed tag "${tag}"` : `No "${tag}" tag to remove` },
        effect: { kind: 'remove_tag', contactId: contact.id, tag },
      }
    }
    case 'create_task': {
      const raw = typeof action.config.title === 'string' ? action.config.title : ''
      if (!raw.trim()) return skip('No task title configured')
      if (!contact) return skip('No contact for the task')
      const title = renderTemplate(raw, contact, customValues).trim()
      if (!title) return skip('The task title came out empty')
      // Due a whole number of days (1 to 365) after this step runs; anything else
      // leaves the due date off rather than guessing.
      const d = action.config.dueInDays
      const days = typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 365 ? d : null
      const dueAt = days ? new Date(at.getTime() + days * DAY_MS).toISOString() : null
      const due = days ? `, due in ${days} ${days === 1 ? 'day' : 'days'}` : ''
      return {
        step: { ...base, status: 'done', detail: `Created task "${title}"${due}` },
        effect: { kind: 'create_task', contactId: contact.id, title, dueAt },
      }
    }
    case 'move_deal': {
      if (!deal || deal.kind === 'no_stage') return skip('No stage configured')
      if (deal.kind === 'stage_gone') return skip('The stage was removed')
      if (!contact) return skip('No contact whose deal to move')
      const { stage, pipelineName, open } = deal
      if (open.length === 0) return skip(`No open deal in ${pipelineName} to move`)
      if (open.length > 1) return skip(`${open.length} open deals in ${pipelineName}, so none was moved`)
      const d = open[0]!
      if (d.stage_id === stage.id) {
        return { step: { ...base, status: 'done', detail: `Deal "${d.name}" is already in ${stage.name}` }, effect: null }
      }
      return {
        step: { ...base, status: 'done', detail: `Moved deal "${d.name}" to ${stage.name}` },
        effect: { kind: 'move_deal', dealId: d.id, stageId: stage.id },
      }
    }
    case 'assign_owner': {
      if (!owner || owner.kind === 'no_person') return skip('No person picked')
      if (owner.kind === 'not_on_team') return skip('That person is no longer on this team')
      if (!contact || owner.kind === 'no_contact') return skip('No contact to assign')
      const { person, previous } = owner
      if (previous?.id === person.id) {
        return { step: { ...base, status: 'done', detail: `Already owned by ${nameOf(person)}` }, effect: null }
      }
      const replacing = previous ? `, replacing ${nameOf(previous)}` : ''
      return {
        step: { ...base, status: 'done', detail: `Assigned to ${nameOf(person)}${replacing}` },
        effect: { kind: 'assign_owner', contactId: contact.id, operatorId: person.id },
      }
    }
    case 'send_sms':
    case 'send_email': {
      const channel = action.type === 'send_sms' ? 'SMS' : 'Email'
      if (!contact) return skip(`No contact to send ${channel}`)
      const body = renderTemplate(
        typeof action.config.body === 'string' ? action.config.body : '',
        contact,
        customValues,
      )
      const subject =
        action.type === 'send_email' && typeof action.config.subject === 'string'
          ? renderTemplate(action.config.subject, contact, customValues)
          : null
      const preview = body.length > 60 ? `${body.slice(0, 60)}…` : body
      return {
        step: { ...base, status: 'done', detail: `${channel} logged: "${preview}"` },
        effect: {
          kind: 'log_activity',
          contactId: contact.id,
          payload: {
            action: action.type,
            channel: action.type === 'send_sms' ? 'sms' : 'email',
            subject,
            body,
            status: 'logged',
          },
        },
      }
    }
    default:
      return skip(`Unsupported action: ${action.type}`)
  }
}

/** What a "Move a deal" step needs, read fresh just before it runs. */
type DealFacts =
  | { kind: 'no_stage' }
  | { kind: 'stage_gone' }
  | {
      kind: 'found'
      stage: { id: string; name: string }
      pipelineName: string
      open: { id: string; name: string; stage_id: string }[]
    }

/** The step's stage, if it is still in this location, and the contact's open deals in
 *  that stage's pipeline. Read right before the step so an earlier step or a person's
 *  edit since the run began is seen. */
async function readDealFacts(
  db: Database,
  locationId: string,
  config: Record<string, unknown>,
  contactId: string | null,
): Promise<DealFacts> {
  const stageId = typeof config.stageId === 'string' ? config.stageId.trim() : ''
  if (!stageId) return { kind: 'no_stage' }
  const pipelines = new PipelinesRepo(db, locationId)
  const stage = await pipelines.getStage(stageId)
  if (!stage) return { kind: 'stage_gone' }
  const pipeline = await pipelines.get(stage.pipeline_id)
  const open = contactId
    ? await db.query<{ id: string; name: string; stage_id: string }>(
        `SELECT id, name, stage_id FROM opportunities
          WHERE location_id = $1 AND contact_id = $2 AND pipeline_id = $3 AND status = 'open'
          ORDER BY created_at`,
        [locationId, contactId, stage.pipeline_id],
      )
    : []
  return { kind: 'found', stage: { id: stage.id, name: stage.name }, pipelineName: pipeline?.name ?? 'this pipeline', open }
}

/** What an "Assign someone" step needs, read fresh just before it runs. */
type OwnerFacts =
  | { kind: 'no_person' }
  | { kind: 'not_on_team' }
  | { kind: 'no_contact' }
  | { kind: 'found'; person: TeamPerson; previous: TeamPerson | null }

type TeamPerson = { id: string; name: string | null }

const nameOf = (p: TeamPerson) => p.name || 'a team member with no name'

/** The step's person, if they still have access to this location, and the contact's
 *  current owner. Read right before the step so an earlier step or a person's edit since
 *  the run began is seen. Only ids and names are read. */
async function readOwnerFacts(
  db: Database,
  locationId: string,
  config: Record<string, unknown>,
  contactId: string | null,
): Promise<OwnerFacts> {
  const operatorId = typeof config.operatorId === 'string' ? config.operatorId.trim() : ''
  if (!operatorId) return { kind: 'no_person' }
  const [person] = await db.query<TeamPerson>(
    `SELECT o.id, o.name FROM operators o
       JOIN operator_locations ol ON ol.operator_id = o.id
      WHERE ol.location_id = $1 AND o.id = $2`,
    [locationId, operatorId],
  )
  if (!person) return { kind: 'not_on_team' }
  if (!contactId) return { kind: 'no_contact' }
  const [current] = await db.query<{ owner_id: string | null; owner_name: string | null }>(
    `SELECT c.owner_id, o.name AS owner_name FROM contacts c
       LEFT JOIN operators o ON o.id = c.owner_id
      WHERE c.location_id = $1 AND c.id = $2`,
    [locationId, contactId],
  )
  if (!current) return { kind: 'no_contact' }
  const previous = current.owner_id ? { id: current.owner_id, name: current.owner_name } : null
  return { kind: 'found', person, previous }
}

/** The contact as a saved tag step left it, so later steps in the same pass see the change
 *  without reading the contact again. Matches the SQL: a tag is added once and removed fully. */
function withTagChange(contact: Contact | null, effect: StepEffect | null): Contact | null {
  if (!contact || !effect) return contact
  const tags = contact.tags ?? []
  if (effect.kind === 'add_tag' && !tags.includes(effect.tag)) return { ...contact, tags: [...tags, effect.tag] }
  if (effect.kind === 'remove_tag') return { ...contact, tags: tags.filter((t) => t !== effect.tag) }
  return contact
}

/**
 * Run a claimed run from its current step until it waits, ends, or can't go on.
 * Every save checks that this worker still holds the claim, so a worker that was
 * presumed dead can't act on a run someone else took over. A failing step is
 * handed back to the sweeper to retry rather than thrown to the caller.
 */
async function executeRun(
  deps: WorkflowRunnerDeps,
  claimed: ClaimedRun,
  token: string,
): Promise<WorkflowRun> {
  const { db } = deps
  const now = deps.now ?? (() => new Date())
  const { actions } = claimed
  let { run, position, attempts } = claimed
  const runsRepo = new WorkflowRunsRepo(db, run.location_id)

  const claim = (): RunClaim => ({ runId: run.id, token, position })
  // An empty save means the run is no longer ours, so report it as it is now.
  const orCurrent = async (saved: WorkflowRun | undefined) => saved ?? (await runsRepo.get(run.id)) ?? run
  // Past the last step, the only thing left is marking the run complete. That
  // gets the same attempt limit as a step, recorded as a "finish" step.
  const allRan = () => position >= actions.length
  const notCompleted = `All steps ran, but the run couldn't be marked complete after ${MAX_ATTEMPTS} attempts`
  const fail = async (detail: string) =>
    orCurrent(
      await runsRepo.fail(claim(), {
        position,
        type: actions[position]?.type ?? 'finish',
        status: 'failed',
        detail: allRan() ? notCompleted : detail,
      }),
    )

  // Errors are counted below, so going over the limit means workers kept dying on
  // this step. Stop before running it again.
  if (attempts > MAX_ATTEMPTS) {
    return fail(`Stopped after ${MAX_ATTEMPTS} attempts that never finished`)
  }

  try {
    // Read once per run, and again after a wait, so edits made meanwhile to the
    // contact or the location's custom values are picked up.
    let contact = run.contact_id
      ? ((await new ContactsRepo(db, run.location_id).get(run.contact_id)) ?? null)
      : null
    const customValues = await new CustomValuesRepo(db, run.location_id).map()

    while (position < actions.length) {
      const action = actions[position]!

      if (action.type === 'wait') {
        const step: WorkflowRunStep = {
          position,
          type: 'wait',
          status: 'waiting',
          detail: `Waiting ${waitLength(action.config)}`.trim(),
        }
        const resumeAt = new Date(now().getTime() + waitMs(action.config))
        const waiting = await runsRepo.startWait(claim(), step, resumeAt)
        return waiting ?? orCurrent(await runsRepo.hold(claim(), now()))
      }

      const deal =
        action.type === 'move_deal'
          ? await readDealFacts(db, run.location_id, action.config, contact?.id ?? null)
          : null
      const owner =
        action.type === 'assign_owner'
          ? await readOwnerFacts(db, run.location_id, action.config, contact?.id ?? null)
          : null
      const { step, effect } = planAction(action, contact, position, customValues, now(), deal, owner)
      const saved = await runsRepo.advance(claim(), step, effect, new Date(now().getTime() + CLAIM_MS))
      // Either the workflow was paused, so hold the run, or the claim was lost, in
      // which case hold does nothing.
      if (!saved) return orCurrent(await runsRepo.hold(claim(), now()))
      run = saved
      contact = withTagChange(contact, effect)
      position += 1
      attempts = 1
    }

    return await orCurrent(await runsRepo.complete(claim()))
  } catch (err) {
    console.error(`workflow run ${run.id} hit an error at step ${position}`, err)
    if (attempts >= MAX_ATTEMPTS) {
      return fail(`Failed after ${MAX_ATTEMPTS} attempts`)
    }
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS)
    return orCurrent(await runsRepo.retryAt(claim(), new Date(now().getTime() + delay)))
  }
}

/**
 * Start a workflow for one contact and run it up to its first wait. The steps are
 * copied into the run, so later edits only affect new runs.
 *
 * `requiresLive` ties the run to the workflow staying live; the dispatcher sets
 * it, while a manual test leaves it off so it can drive a draft. `eventKey` makes
 * starting idempotent: if this event already started this workflow, the existing
 * run is returned untouched, and the sweeper stays responsible for finishing it.
 */
export async function runWorkflow(
  deps: WorkflowRunnerDeps,
  payload: WorkflowRunPayload,
  opts: { requiresLive?: boolean; eventKey?: string } = {},
): Promise<WorkflowRun> {
  const { db } = deps
  const { locationId, workflowId } = payload
  const now = deps.now ?? (() => new Date())

  const workflow = await new WorkflowsRepo(db, locationId).get(workflowId)
  if (!workflow) throw new Error(`workflow ${workflowId} not found in ${locationId}`)

  const saved = await new WorkflowActionsRepo(db, locationId).listByWorkflow(workflowId)
  const actions: RunAction[] = saved.map(({ type, config }) => ({ type, config }))

  const runsRepo = new WorkflowRunsRepo(db, locationId)
  const token = nanoid()
  const run = await runsRepo.create({
    workflowId,
    contactId: payload.contactId,
    triggerType: payload.triggerType,
    actions,
    requiresLive: opts.requiresLive ?? false,
    eventKey: opts.eventKey ?? null,
    token,
    claimExpiresAt: new Date(now().getTime() + CLAIM_MS),
  })
  if (!run) {
    const existing = opts.eventKey ? await runsRepo.getByEvent(workflowId, opts.eventKey) : undefined
    if (!existing) throw new Error(`workflow ${workflowId} run could not be created`)
    return existing
  }
  return executeRun(deps, { run, actions, position: 0, attempts: 1 }, token)
}

/** What one step would do, worked out without doing it. */
export interface WorkflowPreviewStep {
  position: number
  type: string
  outcome: 'run' | 'wait' | 'skip'
  detail: string
  /** The whole message, for steps that would log one. */
  message?: Pick<LoggedMessage, 'channel' | 'subject' | 'body'>
}

/**
 * Dry run: list what each saved step would do for a contact. It only reads, and
 * it plans steps with the same code as a real run. The caller checks that the
 * workflow exists and loads the contact, both in this location.
 */
export async function previewWorkflow(
  db: Database,
  input: { locationId: string; workflowId: string; contact: Contact | null },
): Promise<WorkflowPreviewStep[]> {
  const { locationId, workflowId } = input
  const actions = await new WorkflowActionsRepo(db, locationId).listByWorkflow(workflowId)
  const customValues = await new CustomValuesRepo(db, locationId).map()
  const at = new Date()

  // What earlier steps in this dry run would have changed, kept in memory only, so a later step is
  // planned the way a real run would see it. Nothing is saved.
  let contact = input.contact
  const movedDeals = new Map<string, string>() // deal id -> stage id
  let owner: TeamPerson | null | undefined // undefined until a step would assign someone

  const steps: WorkflowPreviewStep[] = []
  for (const [position, action] of actions.entries()) {
    const base = { position, type: action.type }
    if (action.type === 'wait') {
      const length = waitLength(action.config)
      const detail = length ? `Would wait ${length}` : 'No wait time set, so it would continue soon after'
      steps.push({ ...base, outcome: 'wait', detail })
      continue
    }

    // The same facts a real run reads just before the step, adjusted by this dry run's earlier steps.
    let deal = action.type === 'move_deal' ? await readDealFacts(db, locationId, action.config, contact?.id ?? null) : null
    if (deal?.kind === 'found' && movedDeals.size) {
      deal = { ...deal, open: deal.open.map((d) => ({ ...d, stage_id: movedDeals.get(d.id) ?? d.stage_id })) }
    }
    let facts = action.type === 'assign_owner' ? await readOwnerFacts(db, locationId, action.config, contact?.id ?? null) : null
    if (facts?.kind === 'found' && owner !== undefined) facts = { ...facts, previous: owner }

    const { step, effect } = planAction(action, contact, position, customValues, at, deal, facts)
    if (step.status === 'skipped') {
      steps.push({ ...base, outcome: 'skip', detail: step.detail })
      continue
    }
    contact = withTagChange(contact, effect)
    if (!effect) {
      // Done with nothing to change, such as a deal already in that stage.
      steps.push({ ...base, outcome: 'run', detail: `${step.detail}, so nothing would change` })
      continue
    }
    switch (effect.kind) {
      case 'add_tag':
        steps.push({ ...base, outcome: 'run', detail: `Would add the tag "${effect.tag}"` })
        break
      case 'remove_tag':
        steps.push({ ...base, outcome: 'run', detail: step.detail.startsWith('No ') ? `${step.detail}, so nothing would change` : `Would remove the tag "${effect.tag}"` })
        break
      case 'create_task':
        steps.push({ ...base, outcome: 'run', detail: step.detail.replace(/^Created/, 'Would create') })
        break
      case 'move_deal':
        movedDeals.set(effect.dealId, effect.stageId)
        steps.push({ ...base, outcome: 'run', detail: step.detail.replace(/^Moved/, 'Would move') })
        break
      case 'assign_owner':
        if (facts?.kind === 'found') owner = facts.person
        steps.push({ ...base, outcome: 'run', detail: step.detail.replace(/^Assigned/, 'Would assign') })
        break
      case 'log_activity': {
        const { channel, subject, body } = effect.payload
        steps.push({
          ...base,
          outcome: 'run',
          detail: `Would log this ${channel === 'sms' ? 'SMS' : 'email'} without sending it`,
          message: { channel, subject, body },
        })
        break
      }
    }
  }
  return steps
}

/**
 * Continue every run that is due: finished waits, retries, and runs whose worker
 * died. Safe to call from several processes at once, since each run is claimed by
 * one worker at a time.
 */
export async function resumeDueRuns(deps: WorkflowRunnerDeps): Promise<void> {
  const clock = deps.now ?? (() => new Date())
  for (;;) {
    const now = clock()
    const token = nanoid()
    const claimed = await claimDueRun(deps.db, {
      now,
      token,
      claimExpiresAt: new Date(now.getTime() + CLAIM_MS),
    })
    if (!claimed) return
    await executeRun(deps, claimed, token)
  }
}

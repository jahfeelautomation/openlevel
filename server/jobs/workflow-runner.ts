import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { renderHtmlTemplate, renderTemplate } from '../lib/merge-fields'
import { callProviderOnce } from '../lib/provider-call'
import {
  type SendDeps,
  automationSending,
  emailFooter,
  planSend,
  unsubscribeLink,
} from '../lib/sending/automation-send'
import { type Notify, tellAssigned, tellTeam } from '../notifications/people-alerts'
import { type Contact, ContactsRepo } from '../repos/contacts-repo'
import { CustomValuesRepo } from '../repos/custom-values-repo'
import { PipelinesRepo } from '../repos/pipelines-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import {
  type AutomationSend,
  type ClaimedRun,
  type LoggedMessage,
  type RunAction,
  type RunClaim,
  type StepEffect,
  type WorkflowRun,
  type WorkflowRunStep,
  WorkflowRunsRepo,
  claimDueRun,
  stopRepliedRuns,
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
  /** Text and email providers. Default to the location's own, from settings and the vault. Tests pass fakes. */
  resolveEmail?: SendDeps['resolveEmail']
  resolveSms?: SendDeps['resolveSms']
  /** The public web address for unsubscribe links. Defaults to PUBLIC_APP_URL. */
  publicOrigin?: string
  /** How long to wait for a provider before calling a send uncertain. */
  sendTimeoutMs?: number
  /** Tells a teammate that an automation made them the owner. */
  notify?: Notify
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
 * person on this location's team the contact's owner; notify_team alerts the team in the app and on
 * their phones, once the step is saved; send_sms/send_email render the body with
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
  team: TeamFacts | null = null,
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
    case 'notify_team': {
      if (!alertMessage(action.config, null, {}).written) return skip('No message to send')
      if (!team || team.kind === 'no_person') return skip('Nobody picked to alert')
      if (team.kind === 'not_on_team') return skip('That person is not on this team')
      if (team.kind === 'no_owner') return skip('This contact has no owner to alert')
      const { body } = alertMessage(action.config, contact, customValues)
      if (!body) return skip('The message came out empty for this contact')
      const whom = team.person ? nameOf(team.person) : 'the team'
      return { step: { ...base, status: 'done', detail: `Alerted ${whom}: "${body}"` }, effect: null }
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

/** Who an "Alert the team" step reaches, read fresh just before it runs. */
type TeamFacts =
  | { kind: 'no_person' }
  | { kind: 'not_on_team' }
  | { kind: 'no_owner' }
  | { kind: 'found'; person: TeamPerson | null; contactOwner: string | null }

/** `to` is 'everyone', 'owner' or one person's id. `newOwner` is who an earlier dry-run step would
 *  have made the owner. An owner who has left the team counts as no owner. */
async function readTeamFacts(
  db: Database,
  locationId: string,
  config: Record<string, unknown>,
  contactId: string | null,
  newOwner?: string,
): Promise<TeamFacts> {
  const to = typeof config.to === 'string' ? config.to.trim() : ''
  if (!to) return { kind: 'no_person' }
  const [row] = contactId
    ? await db.query<{ owner_id: string | null }>('SELECT owner_id FROM contacts WHERE location_id = $1 AND id = $2', [
        locationId,
        contactId,
      ])
    : []
  const contactOwner = newOwner ?? row?.owner_id ?? null
  if (to === 'everyone') return { kind: 'found', person: null, contactOwner }
  if (to === 'owner' && !contactOwner) return { kind: 'no_owner' }
  const [person] = await db.query<TeamPerson>(
    `SELECT o.id, o.name FROM operators o
       JOIN operator_locations ol ON ol.operator_id = o.id
      WHERE ol.location_id = $1 AND o.id = $2`,
    [locationId, to === 'owner' ? contactOwner : to],
  )
  if (!person) return { kind: to === 'owner' ? 'no_owner' : 'not_on_team' }
  return { kind: 'found', person, contactOwner }
}

/** The step's message for this contact, and whether anything was written at all. */
function alertMessage(config: Record<string, unknown>, contact: Contact | null, customValues: Record<string, string>) {
  const written = typeof config.message === 'string' ? config.message.trim() : ''
  return { written, body: contact ? renderTemplate(written, contact, customValues).trim() : written }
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

type SendOutcome =
  | { kind: 'step'; step: WorkflowRunStep; effect: StepEffect | null }
  /** Let go of the run until then: outside texting hours, or the claim was lost. */
  | { kind: 'hold'; until: Date }

const SEND_LABEL = { sms: 'Text', email: 'Email' } as const

/** The step and timeline row for a send that was made, or tried. A send left 'sending' by a worker that
 *  stopped is marked uncertain here, because it may have gone out, and it is never sent again. */
async function recordSend(
  repo: WorkflowRunsRepo,
  send: AutomationSend,
  action: RunAction,
  position: number,
): Promise<SendOutcome> {
  let s = send
  if (s.status === 'sending') {
    s = (await repo.finishSend(s.id, { status: 'uncertain', detail: 'the run stopped before the provider answered' })) ??
      (await repo.getSend(s.run_id, s.position)) ?? { ...s, status: 'uncertain' }
  }
  const what = SEND_LABEL[s.channel]
  const preview = s.body.length > 60 ? `${s.body.slice(0, 60)}…` : s.body
  const detail =
    s.status === 'sent'
      ? `${what} sent: "${preview}"`
      : s.status === 'failed'
        ? `${what} not sent: ${s.detail ?? 'the provider refused it'}`
        : `${what} may have gone out, but it was not confirmed, so it is never sent again`
  const payload: LoggedMessage = {
    action: action.type === 'send_sms' ? 'send_sms' : 'send_email',
    channel: s.channel,
    subject: s.subject,
    body: s.body,
    status: s.status === 'sending' ? 'uncertain' : s.status,
    sendId: s.id,
  }
  return {
    kind: 'step',
    step: { position, type: action.type, status: 'done', detail },
    effect: s.contact_id ? { kind: 'log_activity', contactId: s.contact_id, payload } : null,
  }
}

/**
 * A text or email step with sending on. Reads the contact fresh, checks everything planSend checks, waits for
 * texting hours, saves the send as 'sending' while holding the run, makes the one provider call, then records
 * the answer. A retry finds the saved send and never calls the provider again.
 */
async function sendStep(
  deps: WorkflowRunnerDeps,
  repo: WorkflowRunsRepo,
  claim: RunClaim,
  run: WorkflowRun,
  action: RunAction,
  position: number,
  customValues: Record<string, string>,
  at: Date,
): Promise<SendOutcome> {
  const { db } = deps
  const loc = run.location_id
  const channel = action.type === 'send_sms' ? 'sms' : 'email'
  const existing = await repo.getSend(run.id, position)
  if (existing) return recordSend(repo, existing, action, position)

  const contact = run.contact_id ? ((await new ContactsRepo(db, loc).get(run.contact_id)) ?? null) : null
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const rendered = {
    body: contact ? renderTemplate(text(action.config.body), contact, customValues).trim() : '',
    subject: channel === 'email' && contact ? renderTemplate(text(action.config.subject), contact, customValues).trim() : null,
  }
  const plan = await planSend(deps, loc, channel, contact, rendered, at)
  if (plan.kind === 'skip') {
    return { kind: 'step', step: { position, type: action.type, status: 'skipped', detail: plan.detail }, effect: null }
  }
  if (plan.waitUntil) return { kind: 'hold', until: plan.waitUntil }

  const id = nanoid()
  const link = plan.footer ? unsubscribeLink(plan.footer.origin, loc, id) : null
  const body = plan.footer && link ? `${plan.body}${emailFooter(plan.footer.business, plan.footer.postalAddress, link)}` : plan.body
  const claimed = await repo.claimSend(claim, {
    id, contactId: contact!.id, channel, address: plan.address, subject: plan.subject, body, optOutKey: plan.optOutKey,
  })
  if (!claimed) {
    const raced = await repo.getSend(run.id, position)
    if (raced) return recordSend(repo, raced, action, position)
    // Not saved: the run is no longer ours, the workflow was paused, or an opt-out arrived this instant.
    // Let go now; the next pass checks everything again.
    return { kind: 'hold', until: at }
  }

  const result = await callProviderOnce(
    (signal) =>
      plan.send(
        {
          to: plan.address,
          toName: contact!.name ?? undefined,
          subject: plan.subject ?? '',
          body,
          html:
            channel === 'email' && typeof action.config.html === 'string' && action.config.html.includes('{{unsubscribe_url}}') // an HTML body without the unsubscribe link goes as text only
              ? renderHtmlTemplate(action.config.html, contact!, customValues, link ?? '')
              : undefined,
          headers: link ? { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
        },
        signal,
      ),
    deps.sendTimeoutMs,
  )
  const finished = await repo.finishSend(claimed.id, {
    status: result.status,
    detail: result.status === 'failed' ? `the provider refused it (${result.error.status})` : null,
    providerId: result.status === 'sent' ? result.value.externalId : null,
  })
  return recordSend(repo, finished ?? { ...claimed, status: result.status }, action, position)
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

      // Asked fresh before every step, because they can reply while a pass is running. A reply ends the run and
      // never holds it: a held run is due again at once, so the sweeper would take it back forever.
      const replied = await runsRepo.stopIfReplied(claim())
      if (replied) return replied
      const tagged = await runsRepo.stopIfTaggedOut(claim())
      if (tagged) return tagged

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

      // With the location's automation sending on, a text or email step really sends
      // (workflows/automation-send/CONTEXT.md). Off, the default, it is only logged, as before. A step that
      // already has a saved send is always recorded as that send, even if sending was turned off since.
      if (
        (action.type === 'send_sms' || action.type === 'send_email') &&
        ((await automationSending(db, run.location_id)).on || (await runsRepo.getSend(run.id, position)))
      ) {
        const out = await sendStep(deps, runsRepo, claim(), run, action, position, customValues, now())
        if (out.kind === 'hold') {
          return (await runsRepo.stopIfReplied(claim())) ?? orCurrent(await runsRepo.hold(claim(), out.until))
        }
        const saved = await runsRepo.advance(claim(), out.step, out.effect, new Date(now().getTime() + CLAIM_MS))
        if (!saved) return orCurrent(await runsRepo.hold(claim(), now()))
        run = saved
        position += 1
        attempts = 1
        continue
      }

      const deal =
        action.type === 'move_deal'
          ? await readDealFacts(db, run.location_id, action.config, contact?.id ?? null)
          : null
      const owner =
        action.type === 'assign_owner'
          ? await readOwnerFacts(db, run.location_id, action.config, contact?.id ?? null)
          : null
      const team =
        action.type === 'notify_team'
          ? await readTeamFacts(db, run.location_id, action.config, contact?.id ?? null)
          : null
      const { step, effect } = planAction(action, contact, position, customValues, now(), deal, owner, team)
      const saved = await runsRepo.advance(claim(), step, effect, new Date(now().getTime() + CLAIM_MS))
      // Either the workflow was paused, so hold the run, or the claim was lost, in
      // which case hold does nothing.
      if (!saved) return orCurrent(await runsRepo.hold(claim(), now()))
      run = saved
      if (effect?.kind === 'assign_owner') {
        await tellAssigned(deps, {
          what: 'contact', loc: run.location_id, id: effect.contactId, to: effect.operatorId,
          eventKey: `assigned:contact:${effect.contactId}:run:${run.id}:${position}`,
        })
      }
      if (team?.kind === 'found' && step.status === 'done') {
        await tellTeam(deps, {
          loc: run.location_id,
          contact,
          body: alertMessage(action.config, contact, customValues).body,
          only: team.person?.id ?? null,
          contactOwner: team.contactOwner,
          eventKey: `automation:run:${run.id}:${position}`,
        })
      }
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
  opts: { requiresLive?: boolean; eventKey?: string; addedBy?: string } = {},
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
    addedBy: opts.addedBy ?? null,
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
  sendDeps: Omit<SendDeps, 'db'> = {},
): Promise<WorkflowPreviewStep[]> {
  const deps: SendDeps = { db, ...sendDeps }
  const { locationId, workflowId } = input
  const actions = await new WorkflowActionsRepo(db, locationId).listByWorkflow(workflowId)
  const customValues = await new CustomValuesRepo(db, locationId).map()
  const at = new Date()
  const sendingOn = (await automationSending(db, locationId)).on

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

    // With sending on, say what would really happen: the same checks a real send makes, reading only.
    if ((action.type === 'send_sms' || action.type === 'send_email') && sendingOn) {
      const channel = action.type === 'send_sms' ? 'sms' : 'email'
      const text = (v: unknown) => (typeof v === 'string' ? v : '')
      const rendered = {
        body: contact ? renderTemplate(text(action.config.body), contact, customValues).trim() : '',
        subject: channel === 'email' && contact ? renderTemplate(text(action.config.subject), contact, customValues).trim() : null,
      }
      const plan = await planSend(deps, locationId, channel, contact, rendered, at)
      if (plan.kind === 'skip') {
        steps.push({ ...base, outcome: 'skip', detail: plan.detail })
        continue
      }
      const body = plan.footer
        ? `${plan.body}${emailFooter(plan.footer.business, plan.footer.postalAddress, '(their own unsubscribe link)')}`
        : plan.body
      const what = channel === 'sms' ? 'text' : 'email'
      const detail = plan.waitUntil
        ? `Would send this ${what} once texting hours begin where they are (8am to 9pm)`
        : `Would send this ${what}`
      steps.push({ ...base, outcome: 'run', detail, message: { channel, subject: plan.subject, body } })
      continue
    }

    // The same facts a real run reads just before the step, adjusted by this dry run's earlier steps.
    let deal = action.type === 'move_deal' ? await readDealFacts(db, locationId, action.config, contact?.id ?? null) : null
    if (deal?.kind === 'found' && movedDeals.size) {
      deal = { ...deal, open: deal.open.map((d) => ({ ...d, stage_id: movedDeals.get(d.id) ?? d.stage_id })) }
    }
    let facts = action.type === 'assign_owner' ? await readOwnerFacts(db, locationId, action.config, contact?.id ?? null) : null
    if (facts?.kind === 'found' && owner !== undefined) facts = { ...facts, previous: owner }

    const team =
      action.type === 'notify_team'
        ? await readTeamFacts(db, locationId, action.config, contact?.id ?? null, owner?.id)
        : null

    const { step, effect } = planAction(action, contact, position, customValues, at, deal, facts, team)
    if (step.status === 'skipped') {
      steps.push({ ...base, outcome: 'skip', detail: step.detail })
      continue
    }
    contact = withTagChange(contact, effect)
    if (action.type === 'notify_team') {
      steps.push({ ...base, outcome: 'run', detail: step.detail.replace(/^Alerted/, 'Would alert') })
      continue
    }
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
  await stopRepliedRuns(deps.db)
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

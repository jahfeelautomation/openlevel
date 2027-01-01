import type { sendChatwootMessage } from '../lib/chatwoot-client'
import { generateAgentText } from '../lib/agent-engine'
import { AGENT_OUTSIDE_HOURS, AGENT_STATE_UNKNOWN, sendOutboundMessage } from '../lib/outbound'
import { textsBlocked } from '../lib/text-opt-out'
import { resolveSecret as defaultResolveSecret } from '../lib/vault'
import type { Database } from '../db/database'
import { ConversationsRepo } from '../repos/conversations-repo'
import { LocationsRepo } from '../repos/locations-repo'
import { MessagesRepo } from '../repos/messages-repo'
import { ReplyDraftsRepo } from '../repos/reply-drafts-repo'
import { type Notify, tellDraftWaiting } from '../notifications/people-alerts'
import type { WorkflowDispatch } from './workflow-dispatcher'

export type ReplyMode = 'approve-first' | 'autonomous'

/** D-44: Haiku-first; escalate to Sonnet for complex tasks; Opus is OFF. */
export const DRAFT_MODEL = 'claude-haiku-4-5-20251001'

/** The HTTP client the engine talks to. Re-exported from lib/anthropic so the
 *  route + worker + draft path all share the one createMessage-shaped contract. */
export type { ClaudeClient } from '../lib/anthropic'

export interface AgentReplyPayload {
  locationId: string
  conversationId: string
  contactId: string | null
  /** The customer message to answer. Jobs queued before this field existed use the latest one. */
  messageId?: string
}

export interface AgentReplyDeps {
  db: Database
  claude: import('../lib/anthropic').ClaudeClient
  /** Injectable for tests — defaults to the env/Vaultwarden secret resolver. */
  resolveSecret?: typeof defaultResolveSecret
  /** Passed through to the outbound path on the autonomous branch. */
  sendMessage?: typeof sendChatwootMessage
  /** Injectable for tests — how long the autonomous branch waits for the provider. */
  sendTimeoutMs?: number
  /** Fires `appointment_booked` when the agent books in autonomous mode, so a
   *  booking drives the same automation loop the public page does. */
  dispatch?: WorkflowDispatch
  /** Tells the team a drafted reply is waiting for a yes. */
  notify?: Notify
  /** Injectable clock for the agent's availability math (tests pin it). */
  now?: () => Date
}

export interface AgentReplyResult {
  mode: ReplyMode
  drafted?: boolean
  sent?: boolean
  text: string
  skipped?: string
}

/**
 * Draft (and, in autonomous mode, send) an AI reply for one conversation.
 *
 * D-44: the per-client Anthropic key is resolved from Vaultwarden by name
 * `<slug>:anthropic:api_key` and Haiku→Sonnet routing applies (Opus off). The
 * mode comes from the location's settings and DEFAULTS to approve-first — the
 * safe default, where the reply is saved in reply_drafts for operator approval
 * and is NOT sent. Autonomous mode reuses the shared outbound path.
 */
export async function handleAgentReply(
  deps: AgentReplyDeps,
  payload: AgentReplyPayload,
): Promise<AgentReplyResult> {
  const { db } = deps
  const getSecret = deps.resolveSecret ?? defaultResolveSecret

  const location = await new LocationsRepo(db).getById(payload.locationId)
  if (!location) return { mode: 'approve-first', text: '', skipped: 'location not found' }

  const mode: ReplyMode =
    (location.settings as { replyMode?: string }).replyMode === 'autonomous' ? 'autonomous' : 'approve-first'

  const slug = location.client_slug ?? location.slug
  const apiKey = getSecret(`${slug}:anthropic:api_key`)
  if (!apiKey) return { mode, text: '', skipped: 'no anthropic api key for this client' }

  // Someone who texted STOP gets no reply, so the assistant writes none (workflows/opt-outs/CONTEXT.md).
  if (await textsBlocked(db, payload.locationId, payload.contactId)) {
    return { mode, text: '', skipped: 'this person texted STOP' }
  }

  const sendKey = payload.messageId ? `auto:${payload.messageId}` : null
  let inboundId: string | null = null
  if (mode === 'autonomous') {
    if (sendKey && (await new MessagesRepo(db, payload.locationId).getBySendKey(sendKey))) {
      return { mode, text: '', skipped: 'this message was already answered' }
    }
  } else {
    const conversation = await new ConversationsRepo(db, payload.locationId).get(payload.conversationId)
    const latest = conversation?.latest_inbound_id ?? null
    inboundId = payload.messageId ?? latest
    if (!inboundId || inboundId !== latest) return { mode, text: '', skipped: 'not the latest customer message' }
    if ((await new ReplyDraftsRepo(db, payload.locationId).listForInbound(inboundId)).length > 0) {
      return { mode, text: '', skipped: 'this message already has a draft' }
    }
  }

  // The tool-using agent loads its own conversation history and grounds replies
  // in real data. Writes (booking, tagging) exist ONLY in autonomous mode; in
  // approve-first the agent can read to ground the draft but takes no action.
  const text = await generateAgentText({
    client: deps.claude,
    db,
    locationId: payload.locationId,
    contactId: payload.contactId,
    apiKey,
    model: DRAFT_MODEL,
    settings: location.settings as Record<string, unknown> | null,
    allowWrites: mode === 'autonomous',
    dispatch: deps.dispatch,
    now: deps.now,
  })

  if (mode === 'autonomous') {
    const result = await sendOutboundMessage(
      db,
      payload.locationId,
      { conversationId: payload.conversationId, body: text, authorType: 'agent', authorId: null, sendKey },
      { sendMessage: deps.sendMessage, resolveSecret: getSecret, sendTimeoutMs: deps.sendTimeoutMs, now: deps.now },
    )
    // Outside legal texting hours, or with no state to check them by, the assistant may not text by itself.
    // The reply is kept as a draft for a person to approve instead of being lost.
    const held = !result.ok && (result.error === AGENT_OUTSIDE_HOURS || result.error === AGENT_STATE_UNKNOWN)
    if (!held) return { mode, sent: result.status === 200, text }
    const conversation = await new ConversationsRepo(db, payload.locationId).get(payload.conversationId)
    inboundId = payload.messageId ?? conversation?.latest_inbound_id ?? null
    if (!inboundId) return { mode, sent: false, text, skipped: result.error }
  }

  // approve-first (DEFAULT), or an autonomous reply held by the texting hours: save a draft for review.
  // Nothing is sent, and the draft stays out of messages and the timeline.
  const draft = await new ReplyDraftsRepo(db, payload.locationId).create(
    payload.conversationId,
    inboundId!,
    text,
    false,
  )
  if (!draft) return { mode, text, skipped: 'a newer customer message or draft arrived first' }
  await tellDraftWaiting(deps, payload.locationId, draft)
  return { mode, drafted: true, text }
}

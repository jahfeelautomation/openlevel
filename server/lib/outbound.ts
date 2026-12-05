import type { Database } from '../db/database'
import { ChannelLinksRepo } from '../repos/channel-links-repo'
import { type Conversation, ConversationsRepo } from '../repos/conversations-repo'
import { type Message, MessagesRepo } from '../repos/messages-repo'
import { ReplyDraftsRepo } from '../repos/reply-drafts-repo'
import { type ChatwootSendParams, sendChatwootMessage } from './chatwoot-client'
import { callProviderOnce } from './provider-call'
import { TEXTS_BLOCKED, textsBlocked } from './text-opt-out'
import { resolveSecret as defaultResolveSecret } from './vault'

export interface OutboundDeps {
  /** Injectable for tests — defaults to the real Chatwoot HTTP adapter. */
  sendMessage?: typeof sendChatwootMessage
  /** Injectable for tests — defaults to the env/Vaultwarden secret resolver. */
  resolveSecret?: typeof defaultResolveSecret
  /** Injectable for tests: how long to wait for the provider. */
  sendTimeoutMs?: number
}

export interface OutboundInput {
  conversationId: string
  body: string
  /** 'operator' for the human composer, 'agent' for an autonomous reply. */
  authorType: string
  authorId: string | null
  /** Repeating a key returns the first result instead of sending again. */
  sendKey?: string | null
}

export interface ApproveReplyInput {
  conversationId: string
  draftId: string
  text: string
  operatorId: string
}

/**
 * 200 sent, 202 saved but not confirmed, 422 refused by the provider, 409 not
 * allowed (a used key or draft), 400 channel not set up, 404 not found.
 */
export interface OutboundResult {
  ok: boolean
  status: 200 | 202 | 400 | 404 | 409 | 422
  error?: string
  message?: Message
}

type Target = { conversation: Conversation; params: Omit<ChatwootSendParams, 'content' | 'signal'> }

/** Check the conversation and channel before anything is saved or used up. */
async function findTarget(
  db: Database,
  locationId: string,
  conversationId: string,
  deps: OutboundDeps,
): Promise<Target | OutboundResult> {
  const getSecret = deps.resolveSecret ?? defaultResolveSecret
  const conversation = await new ConversationsRepo(db, locationId).get(conversationId)
  if (!conversation) return { ok: false, status: 404, error: 'not found' }
  // Nothing is texted to someone who texted STOP, by a person or the assistant (workflows/opt-outs/CONTEXT.md).
  if (await textsBlocked(db, locationId, conversation.contact_id)) return { ok: false, status: 409, error: TEXTS_BLOCKED }

  const link = await new ChannelLinksRepo(db).getForLocation('chatwoot', locationId)
  if (!link) return { ok: false, status: 400, error: 'no chatwoot channel for this location' }
  const cfg = link.config as { baseUrl?: string; accountId?: string; tokenSecretName?: string }
  const token = cfg.tokenSecretName ? getSecret(cfg.tokenSecretName) : undefined
  if (!cfg.baseUrl || !cfg.accountId || !token) {
    return { ok: false, status: 400, error: 'chatwoot channel is not fully configured' }
  }
  if (!conversation.external_id) {
    return { ok: false, status: 400, error: 'conversation has no chatwoot id' }
  }
  return {
    conversation,
    params: { baseUrl: cfg.baseUrl, accountId: cfg.accountId, conversationId: conversation.external_id, token },
  }
}

/** The API result for a saved message. Reading it never sends anything. */
export function resultFor(message: Message): OutboundResult {
  if (message.status === 'sent') return { ok: true, status: 200, message }
  if (message.status === 'failed') {
    return { ok: false, status: 422, error: 'The provider refused this message. It was not sent.', message }
  }
  return { ok: true, status: 202, message }
}

/**
 * Call the provider once for a message already saved as `sending`, then save the
 * result. Never throws, so a queued job cannot retry a send that may have worked.
 */
async function deliver(
  db: Database,
  locationId: string,
  message: Message,
  params: Target['params'],
  deps: OutboundDeps,
): Promise<OutboundResult> {
  const messages = new MessagesRepo(db, locationId)
  const send = deps.sendMessage ?? sendChatwootMessage
  const result = await callProviderOnce(
    (signal) => send({ ...params, content: message.body ?? '', signal }),
    deps.sendTimeoutMs,
  )
  const externalId = result.status === 'sent' ? result.value.externalId || null : null

  try {
    return resultFor(await messages.finishSend(message.id, result.status, externalId))
  } catch {
    // The provider's answer could not be saved. If this save fails too, the
    // message stays `sending`, which a person can also check and resolve.
    const saved = await messages.finishSend(message.id, 'uncertain', null).catch(() => null)
    return resultFor(saved ?? { ...message, status: 'uncertain' })
  }
}

/**
 * Send a message on a conversation's channel (Chatwoot today). The operator
 * composer and the autonomous agent-reply job both use this. The message is
 * saved as `sending` before the provider is called.
 */
export async function sendOutboundMessage(
  db: Database,
  locationId: string,
  input: OutboundInput,
  deps: OutboundDeps = {},
): Promise<OutboundResult> {
  const target = await findTarget(db, locationId, input.conversationId, deps)
  if ('status' in target) return target

  const messages = new MessagesRepo(db, locationId)
  const message = await messages.startSend(input)
  if (message) return deliver(db, locationId, message, target.params, deps)

  const first = input.sendKey ? await messages.getBySendKey(input.sendKey) : null
  if (!first || first.conversation_id !== input.conversationId || first.body !== input.body) {
    return { ok: false, status: 409, error: 'This send key was already used for a different message.' }
  }
  return resultFor(first)
}

/** Approve a draft and send the approved text once. Approving it again never resends it. */
export async function approveReplyDraft(
  db: Database,
  locationId: string,
  input: ApproveReplyInput,
  deps: OutboundDeps = {},
): Promise<OutboundResult> {
  const target = await findTarget(db, locationId, input.conversationId, deps)
  if ('status' in target) return target

  const drafts = new ReplyDraftsRepo(db, locationId)
  const message = await drafts.approve(input)
  if (message) return deliver(db, locationId, message, target.params, deps)

  const first = await drafts.getApprovedMessage(input.conversationId, input.draftId)
  if (!first || first.body !== input.text) {
    return { ok: false, status: 409, error: 'This draft can no longer be sent.' }
  }
  return resultFor(first)
}

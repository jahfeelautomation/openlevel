import type { Database } from '../db/database'
import { ContactsRepo } from '../repos/contacts-repo'
import { OperatorsRepo } from '../repos/operators-repo'
import { ChannelLinksRepo } from '../repos/channel-links-repo'
import { type Conversation, ConversationsRepo } from '../repos/conversations-repo'
import { MessageFilesRepo } from '../repos/message-files-repo'
import { type Message, MessagesRepo } from '../repos/messages-repo'
import { ReplyDraftsRepo } from '../repos/reply-drafts-repo'
import { sendChatwootMessage } from './chatwoot-client'
import { complianceFor } from './phone-compliance'
import { phoneSettings } from './phone-settings'
import { callProviderOnce } from './provider-call'
import { textingWindow } from './sending/automation-send'
import { createTwilioAdapter } from './sending/twilio-adapter'
import { resolveTwilioAccount } from './sending/twilio-account'
import { TEXTS_BLOCKED, textsBlocked } from './text-opt-out'
import { resolveSecret as defaultResolveSecret } from './vault'

export interface OutboundDeps {
  /** Injectable for tests — defaults to the real Chatwoot HTTP adapter. */
  sendMessage?: typeof sendChatwootMessage
  /** Injectable for tests — defaults to the env/Vaultwarden secret resolver. */
  resolveSecret?: typeof defaultResolveSecret
  /** Injectable for tests: how long to wait for the provider. */
  sendTimeoutMs?: number
  /** Injectable for tests: the HTTP call to Twilio. */
  fetchImpl?: typeof fetch
  /** Injectable for tests: the time the texting-hours rule is checked against. */
  now?: () => Date
}

export interface OutboundInput {
  conversationId: string
  body: string
  /** 'operator' for the human composer, 'agent' for an autonomous reply. */
  authorType: string
  authorId: string | null
  /** Repeating a key returns the first result instead of sending again. */
  sendKey?: string | null
  /** Pictures already uploaded to this location, by id. Texting only. */
  files?: string[]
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

/** Where one message goes: the checked conversation and the one call that hands the text to its channel. */
type Target = {
  conversation: Conversation
  send: (content: string, signal: AbortSignal, pictures?: string[]) => Promise<{ externalId?: string | null }>
}

/** What a person sees when the location has not switched texting on. */
export const TEXTING_OFF = 'Texting is switched off for this location.'
export const AGENT_MAY_NOT_TEXT = 'The assistant may not text from this location. A person must send it.'
/** The assistant texts only inside legal hours where the customer is, the same rule automations and confirmed texts keep. */
export const AGENT_STATE_UNKNOWN =
  "The assistant can't text this person: their state isn't on the contact, so the legal texting hours (8am to 9pm where they are) can't be checked. Nothing was sent."
export const AGENT_OUTSIDE_HOURS =
  "It's outside legal texting hours where this person is (8am to 9pm), so the assistant did not text them. Nothing was sent."

const publicOrigin = () => (process.env.PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '')

type Pictures = { attachments: { fileId: string; contentType: string }[]; links: string[] }

/** The uploaded pictures for one message: what is saved on it, and the one-day links Twilio fetches them from. */
async function findPictures(
  db: Database,
  locationId: string,
  conversation: Conversation,
  ids: string[],
): Promise<Pictures | OutboundResult> {
  if (!ids.length) return { attachments: [], links: [] }
  if (conversation.provider !== 'twilio') return { ok: false, status: 400, error: 'Photos can only be sent by text.' }
  const origin = publicOrigin()
  if (!origin) return { ok: false, status: 400, error: 'Photos need the public web address set (PUBLIC_APP_URL).' }
  const files = await new MessageFilesRepo(db, locationId).list(ids)
  if (files.length !== ids.length) return { ok: false, status: 400, error: 'That photo was not found. Add it again.' }
  return {
    attachments: files.map((f) => ({ fileId: f.id, contentType: f.content_type })),
    links: files.map((f) => `${origin}/api/public/files/${f.token}`),
  }
}

/**
 * A text on a native Twilio conversation (workflows/two-way-sms/CONTEXT.md): the location's own account and number.
 * Refused unless texting is on, and unless the sender is a person or the location lets the assistant text.
 */
async function findTwilioTarget(
  db: Database,
  locationId: string,
  conversation: Conversation,
  authorType: string,
  authorId: string | null,
  deps: OutboundDeps,
): Promise<Target | OutboundResult> {
  const phone = await phoneSettings(db, locationId)
  if (!phone.texting.on) return { ok: false, status: 400, error: TEXTING_OFF }
  // The agents login is the assistant's own account: a text sent through it counts as the assistant's, whatever
  // the route claims, so the gate cannot be walked around by calling the operator API.
  let isAgent = authorType === 'agent'
  if (!isAgent && authorId) isAgent = (await new OperatorsRepo(db).getById(authorId))?.role === 'agent'
  if (isAgent && !phone.agent_may_text.on) return { ok: false, status: 409, error: AGENT_MAY_NOT_TEXT }
  const contact = conversation.contact_id ? await new ContactsRepo(db, locationId).get(conversation.contact_id) : undefined
  // A text the assistant sends by itself keeps the same legal hours as automations and confirmed Assistant texts:
  // 8am to 9pm in the customer's own state, narrowed by the location's quiet hours. Code decides, never the model.
  if (isAgent) {
    const window = textingWindow(contact?.state, (deps.now ?? (() => new Date()))(), (await complianceFor(db, locationId)).hours)
    if (!window.ok) return { ok: false, status: 409, error: 'unknownState' in window ? AGENT_STATE_UNKNOWN : AGENT_OUTSIDE_HOURS }
  }
  const account = await resolveTwilioAccount(db, locationId)
  if (!account.ok) return { ok: false, status: 400, error: `texting is not set up: ${account.reason}` }
  const [customer, ourNumber] = (conversation.external_id ?? '').split('|')
  const to = customer || contact?.phones?.[0]
  const from = ourNumber || account.number
  if (!to || !from) return { ok: false, status: 400, error: 'texting is not set up: no number to text from or to' }
  const origin = publicOrigin()
  const adapter = createTwilioAdapter({
    accountSid: account.accountSid,
    authToken: account.authToken,
    from,
    statusCallbackUrl: origin ? `${origin}/api/public/sms/twilio/${locationId}/status` : undefined,
    fetchImpl: deps.fetchImpl,
  })
  return { conversation, send: (content, signal, mediaUrls) => adapter.sendSms({ to, body: content, mediaUrls, signal }) }
}

/** Check the conversation and channel before anything is saved or used up. */
async function findTarget(
  db: Database,
  locationId: string,
  conversationId: string,
  deps: OutboundDeps,
  authorType = 'operator',
  authorId: string | null = null,
): Promise<Target | OutboundResult> {
  const getSecret = deps.resolveSecret ?? defaultResolveSecret
  const conversation = await new ConversationsRepo(db, locationId).get(conversationId)
  if (!conversation) return { ok: false, status: 404, error: 'not found' }
  // Instagram and Messenger are receive-only (workflows/social-inbox/CONTEXT.md rule 1).
  if (conversation.provider === 'meta') {
    const error =
      conversation.channel === 'sms'
        ? 'OpenLevel cannot send this text. It is a Google Voice copy: reply from Beeper for now.'
        : 'OpenLevel cannot send this yet. Reply in the Instagram or Messenger app.'
    return { ok: false, status: 409, error }
  }
  // Nothing is texted to someone who texted STOP, by a person or the assistant (workflows/opt-outs/CONTEXT.md).
  if (await textsBlocked(db, locationId, conversation.contact_id)) return { ok: false, status: 409, error: TEXTS_BLOCKED }
  if (conversation.provider === 'twilio') return findTwilioTarget(db, locationId, conversation, authorType, authorId, deps)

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
  const params = { baseUrl: cfg.baseUrl, accountId: cfg.accountId, conversationId: conversation.external_id, token }
  const send = deps.sendMessage ?? sendChatwootMessage
  return { conversation, send: (content, signal) => send({ ...params, content, signal }) }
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
  target: Target,
  deps: OutboundDeps,
  pictures?: string[],
): Promise<OutboundResult> {
  const messages = new MessagesRepo(db, locationId)
  const result = await callProviderOnce(
    (signal) => target.send(message.body ?? '', signal, pictures),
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
  const target = await findTarget(db, locationId, input.conversationId, deps, input.authorType, input.authorId)
  if ('status' in target) return target
  const pictures = await findPictures(db, locationId, target.conversation, input.files ?? [])
  if ('status' in pictures) return pictures

  const messages = new MessagesRepo(db, locationId)
  const message = await messages.startSend({ ...input, attachments: pictures.attachments })
  if (message) return deliver(db, locationId, message, target, deps, pictures.links)

  const first = input.sendKey ? await messages.getBySendKey(input.sendKey) : null
  const sameFiles = (first?.attachments as { fileId?: string }[] | undefined)?.map((a) => a.fileId).join() ===
    pictures.attachments.map((a) => a.fileId).join()
  if (!first || first.conversation_id !== input.conversationId || first.body !== input.body || !sameFiles) {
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
  const target = await findTarget(db, locationId, input.conversationId, deps, 'operator', input.operatorId)
  if ('status' in target) return target

  const drafts = new ReplyDraftsRepo(db, locationId)
  const message = await drafts.approve(input)
  if (message) return deliver(db, locationId, message, target, deps)

  const first = await drafts.getApprovedMessage(input.conversationId, input.draftId)
  if (!first || first.body !== input.text) {
    return { ok: false, status: 409, error: 'This draft can no longer be sent.' }
  }
  return resultFor(first)
}

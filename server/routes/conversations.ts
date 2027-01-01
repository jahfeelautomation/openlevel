import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { ClaudeClient } from '../jobs/agent-reply'
import { sendChatwootMessage } from '../lib/chatwoot-client'
import { importThread } from '../lib/dm-import'
import { cancelQueued, isRelayThread, PERSON_ONLY, queueRelayReply } from '../lib/ig-relay'
import { draftConversationReply } from '../lib/draft'
import { withSocialDetails } from '../lib/meta-inbox'
import { approveReplyDraft, sendOutboundMessage } from '../lib/outbound'
import { startText } from '../lib/start-text'
import { textsBlocked } from '../lib/text-opt-out'
import { resolveSecret } from '../lib/vault'
import { ConversationsRepo } from '../repos/conversations-repo'
import { PICTURE_LIMIT, pictureResponse, pictureType } from '../lib/picture'
import { noFile, twilioFile } from '../lib/twilio-file'
import { MessageFilesRepo } from '../repos/message-files-repo'
import { type Message, MessagesRepo } from '../repos/messages-repo'
import { OperatorsRepo } from '../repos/operators-repo'
import { ReplyDraftsRepo } from '../repos/reply-drafts-repo'
import { markDealtWith } from '../notifications/dealt-with'
import type { PushSender } from '../notifications/expo-push'
import { assigneeBefore, type Notify, tellAssigned } from '../notifications/people-alerts'

export interface ConversationsDeps {
  db: Database
  /** Injectable for tests — defaults to the real Chatwoot HTTP adapter. */
  sendMessage?: typeof sendChatwootMessage
  /** Injectable for tests — defaults to the env/Vaultwarden secret resolver. */
  resolveSecret?: typeof resolveSecret
  /** Injectable for tests — how long to wait for the provider. */
  sendTimeoutMs?: number
  /** Fetches a texted picture from Twilio. Injectable for tests. */
  fetchFile?: typeof fetch
  /** The HTTP call to Twilio when sending. Injectable for tests. */
  fetchImpl?: typeof fetch
  /** Claude client for the "Draft from agent" button. When unset, /draft is 501. */
  claude?: ClaudeClient
  /** Tells a teammate something is now theirs. */
  notify?: Notify
  /** Takes alerts off phones once a customer is answered. */
  push?: PushSender
}

/** A person's answer went out, so nobody else needs the alert about the customer's message. */
const answered = async (deps: ConversationsDeps, sent?: Message) => {
  if (sent?.status !== 'sent' || !sent.conversation_id) return
  await markDealtWith(deps, {
    locationId: sent.location_id, screen: 'conversation', id: sent.conversation_id,
    kinds: ['message', 'draft_waiting'], before: sent.created_at,
  })
}

const sendSchema = z
  .object({
    body: z.string(),
    sendKey: z.string().min(8).max(100).optional(),
    /** Pictures uploaded first with POST /:id/files. */
    files: z.array(z.string().min(1).max(100)).max(1).optional(),
  })
  .refine((m) => m.body.length > 0 || Boolean(m.files?.length), 'Write a message or add a photo.')
const importSchema = z.object({
  contactId: z.string().min(1).max(100),
  channel: z.enum(['instagram', 'sms']),
  threadId: z.string().min(1).max(300),
  messages: z
    .array(
      z.object({
        id: z.string().min(1).max(300),
        direction: z.enum(['inbound', 'outbound']),
        body: z.string().max(20000),
        at: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'bad time'),
      }),
    )
    .max(500),
})
// Contract: workflows/message-search/CONTEXT.md
const searchSchema = z.object({ text: z.string().trim().min(2).max(200) })
const resolveSchema = z.object({ outcome: z.enum(['sent', 'not_sent']) })
const approveSchema = z.object({ text: z.string().trim().min(1) })
// One person on this location's team, or null for nobody. The key must be present.
// Contract: workflows/conversation-assign/CONTEXT.md
const assigneeSchema = z.object({ operatorId: z.string().trim().min(1).nullable() })

/**
 * Conversations for the current location. Mounted behind operatorAuth +
 * locationAccess. The send path delegates to the shared sendOutboundMessage
 * helper (lib/outbound), which federates out through Chatwoot and persists the
 * outbound message + timeline event.
 */
export function conversationsRoute(deps: ConversationsDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const conversations = await new ConversationsRepo(deps.db, loc).inbox(100)
    return c.json({ conversations: await withSocialDetails(deps.db, loc, conversations) })
  })

  // Needs review: every AI reply waiting on a person in this location (design/CONTEXT.md). Before '/:id'.
  app.get('/unanswered', async (c) => {
    const conversations = await new ConversationsRepo(deps.db, c.get('locationId')).listUnanswered()
    return c.json({ conversations })
  })

  // The words go in the body, not the address, so they stay out of server logs.
  app.post('/search', zValidator('json', searchSchema), async (c) => {
    const found = await new ConversationsRepo(deps.db, c.get('locationId')).searchMessages(c.req.valid('json').text)
    return c.json({ found })
  })

  app.get('/reply-drafts/waiting', async (c) => {
    const drafts = await new ReplyDraftsRepo(deps.db, c.get('locationId')).listWaitingEverywhere()
    return c.json({ drafts })
  })

  // The text thread with a contact, opened if there is none. Sends nothing.
  app.post('/start', zValidator('json', z.object({ contactId: z.string().min(1) })), async (c) => {
    const result = await startText(deps.db, c.get('locationId'), c.req.valid('json').contactId)
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json({ ok: true, conversation: result.conversation })
  })

  // History copied in from another tool (Beeper). Saves only: no send, no draft, no automation.
  // Contract: workflows/dm-import/CONTEXT.md
  app.post('/import', zValidator('json', importSchema), async (c) => {
    const result = await importThread(deps.db, c.get('locationId'), c.req.valid('json'))
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json(result)
  })

  // A picture or file a customer texted, fetched from Twilio for the signed-in person.
  app.get('/:id/messages/:messageId/files/:n', async (c) => {
    const loc = c.get('locationId')
    const messages = await new MessagesRepo(deps.db, loc).listByConversation(c.req.param('id'))
    const files = messages.find((m) => m.id === c.req.param('messageId'))?.attachments as
      | { url?: string; fileId?: string }[]
      | undefined
    const file = files?.[Number(c.req.param('n'))]
    if (!file?.fileId) return twilioFile(deps.db, loc, file?.url, deps.fetchFile)
    const picture = await new MessageFilesRepo(deps.db, loc).picture(file.fileId)
    return picture ? pictureResponse(picture) : noFile()
  })

  // A picture to text: the raw bytes come in here first, then its id goes with the message.
  app.post(
    '/:id/files',
    bodyLimit({
      maxSize: PICTURE_LIMIT,
      onError: (c) => c.json({ error: 'That photo is too big. The limit is 5 MB.' }, 413),
    }),
    async (c) => {
      const loc = c.get('locationId')
      const conversation = await new ConversationsRepo(deps.db, loc).get(c.req.param('id'))
      if (!conversation) return c.json({ error: 'not found' }, 404)
      if (conversation.provider !== 'twilio') return c.json({ error: 'Photos can only be sent by text.' }, 400)
      const data = new Uint8Array(await c.req.arrayBuffer())
      const type = pictureType(data)
      if (!type) return c.json({ error: 'Only JPEG, PNG and GIF pictures can be texted.' }, 415)
      const file = await new MessageFilesRepo(deps.db, loc).add(type, data, c.get('operatorId'))
      return c.json({ file: { id: file.id, contentType: file.content_type } }, 201)
    },
  )

  app.get('/:id', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const conversation = await new ConversationsRepo(deps.db, loc).get(id)
    if (!conversation) return c.json({ error: 'not found' }, 404)
    const messages = await new MessagesRepo(deps.db, loc).listByConversation(id)
    // Says whether texts are blocked because the customer texted STOP, so the page can say why.
    const textOptedOut = await textsBlocked(deps.db, loc, conversation.contact_id)
    const [detailed] = await withSocialDetails(deps.db, loc, [conversation])
    return c.json({ conversation: detailed, messages, textOptedOut })
  })

  // A person assigns the conversation or clears it, and closes or reopens it. NOT AI tools.
  // Contract: workflows/conversation-assign/CONTEXT.md
  app.put('/:id/assignee', zValidator('json', assigneeSchema), async (c) => {
    const loc = c.get('locationId')
    const { operatorId } = c.req.valid('json')
    const id = c.req.param('id')
    const before = await assigneeBefore(deps, 'conversation', loc, id)
    const conversation = await new ConversationsRepo(deps.db, loc).assign(id, operatorId)
    if (conversation) {
      await tellAssigned(deps, { what: 'conversation', loc, id, to: operatorId, before, by: c.get('operatorId') })
      return c.json({ ok: true, conversation })
    }
    if (operatorId && !(await new OperatorsRepo(deps.db).hasAccess(operatorId, loc))) {
      return c.json({ error: 'Pick someone on this team.' }, 400)
    }
    return c.json({ error: 'not found' }, 404)
  })

  for (const [path, status] of [['close', 'closed'], ['reopen', 'open']] as const) {
    app.post(`/:id/${path}`, async (c) => {
      const loc = c.get('locationId')
      const conversation = await new ConversationsRepo(deps.db, loc).setStatus(c.req.param('id'), status, c.get('operatorId'))
      if (!conversation) return c.json({ error: 'not found' }, 404)
      return c.json({ ok: true, conversation })
    })
  }

  app.post('/:id/messages', zValidator('json', sendSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const id = c.req.param('id')
    const { body, sendKey, files } = c.req.valid('json')
    // An Instagram thread copied from Beeper: a person's Send queues the reply for the relay
    // (workflows/ig-reply-relay/CONTEXT.md). This route is the only door; the shared send path still refuses meta.
    const conversation = await new ConversationsRepo(deps.db, loc).get(id)
    if (conversation && isRelayThread(conversation)) {
      const operator = await new OperatorsRepo(deps.db).getById(operatorId)
      if (!operator || operator.role === 'agent') return c.json({ error: PERSON_ONLY }, 403)
      if (files?.length) return c.json({ error: 'Photos cannot be sent to Instagram from OpenLevel yet.' }, 400)
      const queued = await queueRelayReply(deps.db, loc, {
        conversationId: id, body, operatorId, sendKey: sendKey ? `manual:${sendKey}` : null,
      })
      if (!queued.ok) return c.json({ error: queued.error }, queued.status)
      // The person answered now; a customer message after this press stays waiting, however long the relay takes.
      await markDealtWith(deps, {
        locationId: loc, screen: 'conversation', id, kinds: ['message', 'draft_waiting'], before: queued.message.created_at,
      })
      return c.json({ ok: true, message: queued.message }, 202)
    }
    const result = await sendOutboundMessage(
      deps.db,
      loc,
      {
        conversationId: id,
        body,
        authorType: 'operator',
        authorId: operatorId,
        sendKey: sendKey ? `manual:${sendKey}` : null,
        files,
      },
      deps,
    )
    if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status)
    await answered(deps, result.message)
    return c.json({ ok: true, message: result.message }, result.status)
  })

  // A person takes back an Instagram reply the relay has not taken yet. This never sends.
  app.post('/:id/messages/:messageId/cancel', async (c) => {
    const loc = c.get('locationId')
    const operator = await new OperatorsRepo(deps.db).getById(c.get('operatorId'))
    if (!operator || operator.role === 'agent') return c.json({ error: PERSON_ONLY }, 403)
    const message = await cancelQueued(deps.db, loc, c.req.param('id'), c.req.param('messageId'), c.get('operatorId'))
    if (!message) return c.json({ error: 'This reply is already on its way, so it cannot be cancelled.' }, 409)
    return c.json({ ok: true, message })
  })

  // A person records what happened to an unconfirmed send. This never sends.
  app.post('/:id/messages/:messageId/resolve', zValidator('json', resolveSchema), async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    if (!(await new ConversationsRepo(deps.db, loc).get(id))) return c.json({ error: 'not found' }, 404)
    const message = await new MessagesRepo(deps.db, loc).resolve(
      id,
      c.req.param('messageId'),
      c.req.valid('json').outcome,
      c.get('operatorId'),
    )
    if (!message) return c.json({ error: 'This message does not need checking.' }, 409)
    return c.json({ ok: true, message })
  })

  app.get('/:id/reply-drafts', async (c) => {
    const drafts = await new ReplyDraftsRepo(deps.db, c.get('locationId')).listWaiting(c.req.param('id'))
    return c.json({ drafts })
  })

  app.post('/:id/reply-drafts/:draftId/approve', zValidator('json', approveSchema), async (c) => {
    const result = await approveReplyDraft(
      deps.db,
      c.get('locationId'),
      {
        conversationId: c.req.param('id'),
        draftId: c.req.param('draftId'),
        text: c.req.valid('json').text,
        operatorId: c.get('operatorId'),
      },
      deps,
    )
    if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status)
    await answered(deps, result.message)
    return c.json({ ok: true, message: result.message }, result.status)
  })

  app.post('/:id/reply-drafts/:draftId/reject', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    if (!(await new ConversationsRepo(deps.db, loc).get(id))) return c.json({ error: 'not found' }, 404)
    const draft = await new ReplyDraftsRepo(deps.db, loc).reject(id, c.req.param('draftId'), c.get('operatorId'))
    if (!draft) return c.json({ error: 'This draft was already decided.' }, 409)
    await markDealtWith(deps, { locationId: loc, screen: 'conversation', id, kinds: ['draft_waiting'] })
    return c.json({ ok: true })
  })

  // "Draft from agent" — save an AI draft for the operator to review, or return
  // the one already waiting. Never sends. `text` is kept for older clients.
  app.post('/:id/draft', async (c) => {
    if (!deps.claude) return c.json({ error: 'drafting is not configured' }, 501)
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const result = await draftConversationReply(
      { db: deps.db, claude: deps.claude, resolveSecret: deps.resolveSecret },
      loc,
      id,
    )
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json({ text: result.text, draft: result.draft })
  })

  return app
}

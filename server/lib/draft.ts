import type { Database } from '../db/database'
import { type ClaudeClient, DRAFT_MODEL } from '../jobs/agent-reply'
import { ConversationsRepo } from '../repos/conversations-repo'
import { LocationsRepo } from '../repos/locations-repo'
import { type ReplyDraft, ReplyDraftsRepo } from '../repos/reply-drafts-repo'
import { generateAgentText } from './agent-engine'
import { resolveSecret as defaultResolveSecret } from './vault'

export interface DraftDeps {
  db: Database
  claude: ClaudeClient
  /** Injectable for tests — defaults to the env/Vaultwarden secret resolver. */
  resolveSecret?: typeof defaultResolveSecret
}

export interface DraftResult {
  ok: boolean
  status: 200 | 400 | 404 | 409
  text?: string
  draft?: ReplyDraft & { outdated: boolean }
  error?: string
}

/**
 * Save an AI draft for the latest customer message when an operator asks for one
 * ("Draft from agent"), or return the draft already waiting. It never sends: the
 * operator reviews it like any other draft. The per-client Anthropic key is
 * resolved by name `<slug>:anthropic:api_key` (D-44/D-36) and Haiku is the draft
 * model (Opus off). Rules: workflows/reply-approval/CONTEXT.md.
 */
export async function draftConversationReply(
  deps: DraftDeps,
  locationId: string,
  conversationId: string,
): Promise<DraftResult> {
  const { db } = deps
  const getSecret = deps.resolveSecret ?? defaultResolveSecret

  const location = await new LocationsRepo(db).getById(locationId)
  if (!location) return { ok: false, status: 404, error: 'location not found' }

  const slug = location.client_slug ?? location.slug
  const apiKey = getSecret(`${slug}:anthropic:api_key`)
  if (!apiKey) return { ok: false, status: 400, error: 'no anthropic key configured for this client' }

  const conversation = await new ConversationsRepo(db, locationId).get(conversationId)
  if (!conversation) return { ok: false, status: 404, error: 'conversation not found' }
  // Receive only (workflows/social-inbox/CONTEXT.md): a draft here could never be sent.
  if (conversation.provider === 'meta') {
    return { ok: false, status: 409, error: conversation.channel === 'sms' ? 'This is a Google Voice copy. Reply from Beeper for now.' : 'Reply in the Instagram or Messenger app. OpenLevel cannot send this yet.' }
  }

  const inboundId = conversation.latest_inbound_id
  if (!inboundId) return { ok: false, status: 409, error: 'There is no customer message to answer yet.' }
  const drafts = new ReplyDraftsRepo(db, locationId)
  const existing = await current(drafts, inboundId)
  if (existing) return existing

  // Draft path is ALWAYS read-only: allowWrites:false withholds the write tools
  // and refuses them in the dispatcher, so the agent grounds the draft against
  // real data but never books, tags, or sends. The operator approves the text.
  const text = await generateAgentText({
    client: deps.claude,
    db,
    locationId,
    contactId: conversation.contact_id,
    apiKey,
    model: DRAFT_MODEL,
    settings: location.settings as Record<string, unknown> | null,
    allowWrites: false,
  })
  const draft = await drafts.create(conversationId, inboundId, text, true)
  if (draft) return { ok: true, status: 200, text, draft: { ...draft, outdated: false } }
  return (
    (await current(drafts, inboundId)) ?? {
      ok: false,
      status: 409,
      error: 'The customer wrote again. Ask for a new draft.',
    }
  )
}

/** The answer when this customer message already has a waiting or approved draft. */
async function current(drafts: ReplyDraftsRepo, inboundId: string): Promise<DraftResult | null> {
  const all = await drafts.listForInbound(inboundId)
  const waiting = all.find((d) => d.status === 'waiting')
  if (waiting) {
    return { ok: true, status: 200, text: waiting.draft_text, draft: { ...waiting, outdated: false } }
  }
  if (all.some((d) => d.status === 'approved')) {
    return { ok: false, status: 409, error: 'A reply to this message was already approved.' }
  }
  return null
}

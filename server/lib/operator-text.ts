import type { Database } from '../db/database'
import { type OutboundDeps, sendOutboundMessage } from './outbound'
import { complianceFor } from './phone-compliance'
import { phoneFeatureOn } from './phone-settings'
import { textingWindow } from './sending/automation-send'
import { startText } from './start-text'

export interface AssistantTextDeps {
  db: Database
  locationId: string
  now: () => Date
  /** The person who confirmed it. Without one it counts as the assistant texting by itself. */
  operatorId?: string | null
  outbound?: OutboundDeps
}

/**
 * Sends a text the Assistant prepared and someone confirmed, from the business's own number and into the
 * conversation, and says what happened. Every texting rule holds: STOP, the texting switch, "assistant may text",
 * and legal hours where the customer is. Null when the business has texting off, so the older way still applies.
 * Contract: workflows/assistant/CONTEXT.md
 */
export async function sendAssistantText(
  { db, locationId, now, operatorId, outbound }: AssistantTextDeps,
  text: { contactId: string; who: string; state: string; body: string; nonce: string },
): Promise<string | null> {
  if (!(await phoneFeatureOn(db, locationId, 'texting'))) return null

  const { hours } = await complianceFor(db, locationId)
  const window = textingWindow(text.state, now(), hours)
  if (!window.ok && 'unknownState' in window) {
    return `I don't know which state ${text.who} is in, so I can't tell which texting hours are legal there. Set their state on the contact, then I can send. Nothing was sent.`
  }
  if (!window.ok) return "It's outside legal texting hours where they are right now, so nothing was sent."

  const thread = await startText(db, locationId, text.contactId)
  if (!thread.ok) return `${thread.error} Nothing was sent.`
  // The proposal's one-time key makes a second tap return the first result instead of sending again.
  const result = await sendOutboundMessage(
    db,
    locationId,
    {
      conversationId: thread.conversation.id,
      body: text.body,
      authorType: operatorId ? 'operator' : 'agent',
      authorId: operatorId ?? null,
      sendKey: `assistant:${text.nonce}`,
    },
    // The same clock decides the hours here and in the outbound check.
    { now, ...outbound },
  )
  if (!result.ok) return result.status === 422 ? result.error! : `${result.error} Nothing was sent.`
  return result.status === 200
    ? `Sent your text to ${text.who}.`
    : `I couldn't confirm the text to ${text.who} went through. Check the conversation before sending again, so they don't get it twice.`
}

// Pure helpers for the inbox list (workflows/conversation-assign/CONTEXT.md). They only arrange what the app
// already saved. Nothing here saves, sends or guesses anything.
import type { Conversation, TeamMember } from '../../lib/api'

export type InboxFilter = 'open' | 'mine' | 'closed'

const isClosed = (c: Conversation) => c.status === 'closed'

/** Open: everything not closed. Mine: open and assigned to me. Closed: only closed. */
export function filterConversations(list: Conversation[], filter: InboxFilter, me: string | null): Conversation[] {
  if (filter === 'closed') return list.filter(isClosed)
  if (filter === 'mine') return me ? list.filter((c) => !isClosed(c) && c.assignee === me) : []
  return list.filter((c) => !isClosed(c))
}

/** The header count, saying exactly what the list shows. */
export function countText(list: Conversation[], filter: InboxFilter, me: string | null): string {
  const n = filterConversations(list, filter, me).length
  if (filter === 'closed') return `${n} closed`
  if (filter === 'mine') return `${n} open, assigned to you`
  return `${n} open`
}

/** Who a conversation is assigned to, in words. Never shows an id. */
export function assigneeText(assignee: string | null, team: TeamMember[] | null, me: string | null): string {
  if (!assignee) return 'Nobody'
  if (assignee === me) return 'You'
  if (!team) return 'Someone on the team'
  const person = team.find((p) => p.id === assignee)
  if (!person) return 'Someone no longer on this team'
  return person.name?.trim() || 'Team member with no name'
}

/**
 * The Conversations next step (design/CONTEXT.md): the customer who has waited longest for a reply. The server
 * sends the Waiting-for-a-reply list (the same one Today shows) with open conversations only, longest wait first,
 * so this is its first entry. It is not checked against the inbox list, which holds only the newest 100: someone
 * waiting a long time must never be dropped for that. Null when everyone has had a reply.
 */
export function longestWaiting<T>(unanswered: T[]): T | null {
  return unanswered[0] ?? null
}

/** A customer's message cut to fit the next-step card. */
export function shortQuote(text: string, max = 160): string {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

/** Conversations with an AI reply waiting for a person to approve, edit or reject it. */
export function conversationsWithDrafts(drafts: { conversation_id: string }[]): Set<string> {
  return new Set(drafts.map((d) => d.conversation_id))
}

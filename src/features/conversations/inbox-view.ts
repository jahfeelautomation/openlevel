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

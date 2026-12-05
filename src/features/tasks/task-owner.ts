// Pure helpers for task owner and priority (workflows/task-owner/CONTEXT.md). They only show what is saved.
import type { BadgeProps } from '../../components/ui/badge'
import type { ContactTask, TaskPriority, TaskRepeat, TeamMember } from '../../lib/api'
import { assigneeText } from '../conversations/inbox-view'

export type TaskOwnerFilter = 'all' | 'mine'

/** All tasks, or only the ones I own. With no signed-in person, Mine is empty. */
export function filterByOwner<T extends Pick<ContactTask, 'assignee'>>(tasks: T[], filter: TaskOwnerFilter, me: string | null): T[] {
  if (filter === 'all') return tasks
  return me ? tasks.filter((t) => t.assignee === me) : []
}

/** A badge for high or low priority. Normal shows nothing, so the list stays quiet. */
export function priorityBadge(priority: TaskPriority | undefined): { label: string; variant: BadgeProps['variant'] } | null {
  if (priority === 'high') return { label: 'High priority', variant: 'rose' }
  if (priority === 'low') return { label: 'Low priority', variant: 'slate' }
  return null
}

/** "Repeats weekly" and so on, or null for a task that does not repeat. Contract: workflows/task-repeat/CONTEXT.md */
export function repeatText(repeat: TaskRepeat | undefined): string | null {
  if (repeat === 'daily') return 'Repeats daily'
  if (repeat === 'weekly') return 'Repeats weekly'
  if (repeat === 'monthly') return 'Repeats monthly'
  return null
}

/** "Owner: <name>" for an owned task, or null for nobody. Never shows an id. */
export function ownerLine(assignee: string | null | undefined, team: TeamMember[] | null, me: string | null): string | null {
  if (!assignee) return null
  return `Owner: ${assigneeText(assignee, team, me)}`
}

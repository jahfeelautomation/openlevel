import { dayId } from './when'

interface Groupable {
  due_at: string | null
  completed_at: string | null
  assignee?: string | null
  priority?: string
}

export type TaskFilter = 'open' | 'done'

const RANK: Record<string, number> = { high: 0, normal: 1, low: 2 }
const time = (iso: string | null) => (iso ? new Date(iso).getTime() : Infinity)

/** The task list in the order the work should be done. */
export function taskGroups<T extends Groupable>(
  tasks: T[],
  { now, show = 'open', onlyFor }: { now: Date; show?: TaskFilter; onlyFor?: string },
): { title: string; data: T[] }[] {
  const mine = onlyFor ? tasks.filter((task) => task.assignee === onlyFor) : tasks
  if (show === 'done') {
    const done = mine.filter((task) => task.completed_at).sort((a, b) => time(b.completed_at) - time(a.completed_at))
    return done.length ? [{ title: 'Done', data: done }] : []
  }

  const groups: Record<string, T[]> = { Late: [], Today: [], 'Coming up': [], 'No date': [] }
  for (const task of mine) {
    if (task.completed_at) continue
    if (!task.due_at) groups['No date'].push(task)
    else if (time(task.due_at) < now.getTime()) groups.Late.push(task)
    else if (dayId(new Date(task.due_at)) === dayId(now)) groups.Today.push(task)
    else groups['Coming up'].push(task)
  }
  return Object.entries(groups)
    .filter(([, data]) => data.length)
    .map(([title, data]) => ({
      title,
      data: data.sort((a, b) =>
        (a.due_at && b.due_at ? time(a.due_at) - time(b.due_at) : 0) || (RANK[a.priority ?? 'normal'] ?? 1) - (RANK[b.priority ?? 'normal'] ?? 1)),
    }))
}

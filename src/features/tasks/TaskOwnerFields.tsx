import type { TaskPriority, TaskRepeat, TeamMember } from '../../lib/api'

/**
 * The owner and priority pickers for a task. A person picks both; the server only accepts someone on this team,
 * so the list is a convenience, not the guard. Contract: workflows/task-owner/CONTEXT.md
 */
export function TaskOwnerFields({
  owner,
  priority,
  team,
  me,
  onOwner,
  onPriority,
  repeat,
  onRepeat,
}: {
  owner: string
  priority: TaskPriority
  team: TeamMember[] | null
  me: string | null
  onOwner: (id: string) => void
  onPriority: (p: TaskPriority) => void
  /** How often it comes back once done (workflows/task-repeat/CONTEXT.md). */
  repeat: TaskRepeat
  onRepeat: (r: TaskRepeat) => void
}) {
  const gone = !!owner && !!team && !team.some((p) => p.id === owner)
  const cls = 'rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700'
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-1.5 text-xs text-slate-400">
        Owner
        <select aria-label="Owner" value={owner} onChange={(e) => onOwner(e.target.value)} className={cls}>
          <option value="">Nobody</option>
          {gone ? (
            <option value={owner} disabled>
              Someone no longer on this team
            </option>
          ) : null}
          {(team ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === me ? `You (${p.name?.trim() || 'no name'})` : p.name?.trim() || 'Team member with no name'}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs text-slate-400">
        Priority
        <select aria-label="Priority" value={priority} onChange={(e) => onPriority(e.target.value as TaskPriority)} className={cls}>
          <option value="low">Low</option>
          <option value="normal">Normal</option>
          <option value="high">High</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs text-slate-400">
        Repeats
        <select aria-label="Repeats" value={repeat} onChange={(e) => onRepeat(e.target.value as TaskRepeat)} className={cls}>
          <option value="none">Never</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
        </select>
      </label>
    </div>
  )
}

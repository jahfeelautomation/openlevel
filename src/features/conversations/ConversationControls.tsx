import { useRef, useState } from 'react'
import { type Conversation, type TeamMember, api } from '../../lib/api'
import { assigneeText } from './inbox-view'

/**
 * Assign the open conversation to someone on this team, and close or reopen it. A person does both; no AI.
 * The server only accepts someone with access to this location, so the list is a convenience, not the guard.
 * Contract: workflows/conversation-assign/CONTEXT.md
 */
export function ConversationControls({
  locationId,
  conversation,
  team,
  me,
  onChanged,
}: {
  locationId: string
  conversation: Conversation
  team: TeamMember[] | null
  me: string | null
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const closed = conversation.status === 'closed'
  const gone = !!conversation.assignee && !!team && !team.some((p) => p.id === conversation.assignee)

  async function run(fn: () => Promise<unknown>) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not save that.')
    } finally {
      sending.current = false
      setBusy(false)
      onChanged()
    }
  }

  return (
    <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto sm:shrink-0" data-testid="conversation-controls">
      <label className="flex items-center gap-1.5 text-xs text-slate-500">
        <span>Assigned to</span>
        <select
          aria-label="Assigned to"
          value={conversation.assignee ?? ''}
          disabled={busy || team === null}
          onChange={(e) => {
            const next = e.target.value || null
            void run(() => api.assignConversation(locationId, conversation.id, next))
          }}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
        >
          <option value="">Nobody</option>
          {gone ? (
            <option value={conversation.assignee ?? ''} disabled>
              {assigneeText(conversation.assignee, team, me)}
            </option>
          ) : null}
          {(team ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === me ? `You (${p.name?.trim() || 'no name'})` : p.name?.trim() || 'Team member with no name'}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(() =>
            closed ? api.reopenConversation(locationId, conversation.id) : api.closeConversation(locationId, conversation.id),
          )
        }
        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        {closed ? 'Reopen' : 'Close'}
      </button>
      {error ? (
        <p role="alert" className="w-full text-right text-xs text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  )
}

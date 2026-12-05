import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PageSpinner } from '../../components/ui/spinner'
import { type WaitingDraft, api } from '../../lib/api'
import { useTenant } from '../../state/location'
import { ReviewPanel } from '../conversations/ReviewPanel'

/**
 * Needs review: every AI reply still waiting for a person, in one place. The same
 * panel as the conversation decides each one, so the reply-approval rules hold
 * here too (workflows/reply-approval/CONTEXT.md). Drafts a newer customer message
 * made out of date are left off; they show in their conversation.
 */
export function NeedsReviewPage() {
  const loc = useTenant().current?.id
  const [drafts, setDrafts] = useState<WaitingDraft[] | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    if (!loc) return
    try {
      setDrafts((await api.waitingDrafts(loc)).drafts)
      setFailed(false)
    } catch {
      setFailed(true)
      setDrafts([])
    }
  }, [loc])

  useEffect(() => {
    setDrafts(null)
    void load()
  }, [load])

  if (!loc || drafts === null) return <PageSpinner label="Loading what needs review" />

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-5 sm:p-8">
        <header>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Needs review</h1>
          <p className="text-xs text-slate-500">AI replies waiting for you. Nothing is sent until you approve it.</p>
        </header>
        {failed ? (
          <p className="text-sm text-rose-600">Could not load the replies. Reload the page to try again.</p>
        ) : drafts.length === 0 ? (
          <p className="rounded-2xl bg-surface p-5 text-sm text-slate-500 shadow-sm" data-testid="review-empty">
            Nothing is waiting for review.
          </p>
        ) : (
          drafts.map((d) => (
            <article key={d.id} className="rounded-2xl bg-surface p-4 shadow-sm" data-testid="review-item">
              <div className="mb-3 flex items-center justify-between gap-3 px-1">
                <p className="truncate text-sm font-semibold text-ink">
                  {d.contact_id ? (
                    <Link to={`/contacts/${d.contact_id}`} className="hover:underline">
                      {d.contact_name ?? 'Contact'}
                    </Link>
                  ) : (
                    (d.contact_name ?? 'Contact')
                  )}
                </p>
                <Link
                  to={`/conversations/${d.conversation_id}`}
                  className="shrink-0 text-xs font-medium text-slate-500 hover:text-ink"
                >
                  Open conversation
                </Link>
              </div>
              {d.customer_message ? (
                <p className="mb-3 rounded-xl bg-panel px-3 py-2 text-sm text-ink" data-testid="review-customer-message">
                  <span className="block text-xs font-medium text-slate-500">They wrote</span>
                  {d.customer_message}
                </p>
              ) : null}
              <ReviewPanel
                key={d.id}
                locationId={loc}
                conversationId={d.conversation_id}
                drafts={[d]}
                onChanged={() => void load()}
              />
            </article>
          ))
        )}
      </div>
    </div>
  )
}

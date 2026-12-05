import { Send, Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Textarea } from '../../components/ui/textarea'
import { ApiError, type ReplyDraft, api } from '../../lib/api'

/**
 * AI replies waiting for a person. The server decides whether a draft can still
 * be sent; this screen only shows it. Key the panel by conversation.
 * Rules: workflows/reply-approval/CONTEXT.md.
 */
export function ReviewPanel({
  locationId,
  conversationId,
  drafts,
  onChanged,
}: {
  locationId: string
  conversationId: string
  drafts: ReplyDraft[]
  onChanged: () => void
}) {
  // Kept here because a decided draft's card disappears.
  const [error, setError] = useState<{ draftId: string; text: string } | null>(null)
  const [busy, setBusy] = useState<{ draftId: string; action: 'approve' | 'reject' } | null>(null)
  // React state updates too late to stop a second click, so a ref does it.
  const busyNow = useRef(false)

  async function decide(draftId: string, action: 'approve' | 'reject', text: string) {
    if (busyNow.current) return
    busyNow.current = true
    setBusy({ draftId, action })
    setError(null)
    try {
      if (action === 'approve') await api.approveDraft(locationId, conversationId, draftId, text)
      else await api.rejectDraft(locationId, conversationId, draftId)
    } catch (e) {
      const text =
        e instanceof ApiError && e.status < 500
          ? e.message
          : 'No clear answer from OpenLevel. Check the messages above before you try again.'
      setError({ draftId, text })
    } finally {
      busyNow.current = false
      setBusy(null)
      onChanged()
    }
  }

  if (drafts.length === 0 && !error) return null

  return (
    <section
      aria-label="AI replies to review"
      className="ol-scroll max-h-[45%] shrink-0 space-y-2 overflow-y-auto border-t border-suggest-line bg-canvas px-4 py-3"
    >
      {error && !drafts.some((d) => d.id === error.draftId) ? (
        <ErrorNote text={`About an earlier draft: ${error.text}`} />
      ) : null}
      {drafts.map((d) => (
        <DraftCard
          key={d.id}
          draft={d}
          error={error?.draftId === d.id ? error.text : null}
          disabled={busy !== null}
          sending={busy?.draftId === d.id && busy.action === 'approve'}
          onDecide={(action, text) => void decide(d.id, action, text)}
        />
      ))}
    </section>
  )
}

function ErrorNote({ text }: { text: string }) {
  return (
    <p role="alert" className="my-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
      {text}
    </p>
  )
}

function DraftCard({
  draft,
  error,
  disabled,
  sending,
  onDecide,
}: {
  draft: ReplyDraft
  error: string | null
  disabled: boolean
  sending: boolean
  onDecide: (action: 'approve' | 'reject', text: string) => void
}) {
  // Keeps the reviewer's edits if a newer message makes this draft outdated.
  const [text, setText] = useState(draft.draft_text)

  if (draft.outdated) {
    return (
      <div data-draft="outdated" className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <p className="text-xs font-medium text-amber-900">
          The customer wrote again, so this reply can no longer be sent.
        </p>
        <p className="mt-1 whitespace-pre-wrap text-sm text-slate-500">{text}</p>
        {error ? <ErrorNote text={error} /> : null}
        <Button
          className="mt-2"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onDecide('reject', text)}
        >
          Dismiss
        </Button>
      </div>
    )
  }

  return (
    // A decision waiting on a person looks like the design's suggestion card (design/CONTEXT.md).
    <div data-draft="current" className="rounded-2xl border border-suggest-line bg-suggest p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-suggest-ink">Agent suggestion / Not sent</p>
      <p className="mb-2 mt-0.5 flex items-center gap-1 text-sm text-slate-700">
        <Sparkles className="h-3.5 w-3.5" /> AI reply. Nothing is sent until you approve it.
      </p>
      <Textarea
        aria-label="AI reply"
        rows={3}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
      />
      {error ? <ErrorNote text={error} /> : null}
      <div className="mt-2 flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          className="border-transparent bg-suggest-button text-ink hover:bg-suggest-line"
          disabled={disabled}
          onClick={() => onDecide('reject', text)}
        >
          Reject
        </Button>
        <Button
          size="sm"
          disabled={disabled || text.trim().length === 0}
          onClick={() => onDecide('approve', text.trim())}
        >
          <Send className="h-4 w-4" />
          {sending ? 'Sending…' : 'Approve and send'}
        </Button>
      </div>
    </div>
  )
}

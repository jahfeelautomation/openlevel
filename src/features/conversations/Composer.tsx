import { Send, Sparkles } from 'lucide-react'
import { nanoid } from 'nanoid'
import { type KeyboardEvent, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Textarea } from '../../components/ui/textarea'
import { ApiError, api } from '../../lib/api'

/** Operator message composer. "Draft from agent" adds an AI reply to the review
 *  panel above it. Key it by conversation, so nothing carries over. `relay` is an Instagram thread: Send queues
 *  the reply for the relay to send (workflows/ig-reply-relay/CONTEXT.md), and there is no AI draft. */
export function Composer({
  locationId,
  conversationId,
  onChanged,
  relay = false,
}: {
  locationId: string
  conversationId: string
  onChanged: () => void
  relay?: boolean
}) {
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // React state updates too late to stop a second click, so refs do it.
  const sendingNow = useRef(false)
  const draftingNow = useRef(false)
  // Kept after an unclear error, so trying the same text again cannot send it twice.
  const lastTry = useRef<{ text: string; key: string } | null>(null)

  async function send() {
    const text = body.trim()
    if (!text || sendingNow.current) return
    sendingNow.current = true
    setSending(true)
    setError(null)
    if (lastTry.current?.text !== text) lastTry.current = { text, key: nanoid() }
    try {
      await api.sendMessage(locationId, conversationId, text, lastTry.current.key)
      lastTry.current = null
      setBody('')
    } catch (e) {
      // These answers are final, so sending the same text again is a new message.
      if (e instanceof ApiError && e.status < 500 && e.status !== 408) {
        lastTry.current = null
        setError(e.message)
      } else {
        setError('No clear answer from OpenLevel. Check the messages above before you try again.')
      }
    } finally {
      sendingNow.current = false
      setSending(false)
      onChanged()
    }
  }

  async function draftFromAgent() {
    if (draftingNow.current) return
    draftingNow.current = true
    setDrafting(true)
    setError(null)
    try {
      await api.draft(locationId, conversationId)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to draft a reply.')
    } finally {
      draftingNow.current = false
      setDrafting(false)
      onChanged()
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <div className="border-t border-slate-200 bg-white px-4 py-3">
      {error ? (
        <p className="mb-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">{error}</p>
      ) : null}
      {relay ? (
        <p data-testid="relay-note" className="mb-2 text-xs text-slate-500">
          Sends as an Instagram message from this account. It goes out the next time the inbox is checked, every 5
          minutes from 6am to 9pm.
        </p>
      ) : null}
      <Textarea
        rows={3}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={onKeyDown}
        disabled={sending}
        placeholder={relay ? 'Write an Instagram reply…' : 'Write a reply…'}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        {relay ? (
          <span />
        ) : (
          <Button variant="outline" size="sm" onClick={() => void draftFromAgent()} disabled={drafting}>
            <Sparkles className={drafting ? 'h-4 w-4 animate-pulse text-brand-500' : 'h-4 w-4 text-brand-500'} />
            {drafting ? 'Drafting…' : 'Draft from agent'}
          </Button>
        )}
        {/* keyboard hint is desktop-only — a phone has no Enter-to-send */}
        <span className="hidden text-[11px] text-slate-400 lg:inline">
          Enter to send · Shift+Enter for a new line
        </span>
        <Button size="sm" onClick={() => void send()} disabled={sending || body.trim().length === 0}>
          <Send className="h-4 w-4" />
          {sending ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </div>
  )
}

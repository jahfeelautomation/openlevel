import { Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { ApiError, type Message, api } from '../../lib/api'
import { cn, relativeTime } from '../../lib/utils'

/** The reason the server saves when a person cancels a queued Instagram reply (server/lib/ig-relay.ts). */
const CANCELLED = 'Cancelled before it was sent.'

/** What to tell the operator about an outbound message. Nothing for a normal send. */
function statusLabel(m: Message): { text: string; className: string } | null {
  if (m.direction !== 'outbound') return null
  const bad = 'font-medium text-rose-700'
  if (m.status === 'draft') return { text: 'Old draft, never sent', className: 'font-medium text-brand-600' }
  if (m.status === 'queued') return { text: 'Waiting to send. Checked every 5 minutes, 6am to 9pm.', className: 'font-medium text-slate-500' }
  if (m.status === 'failed') {
    if (m.delivery_error === CANCELLED) return { text: 'Cancelled, not sent', className: 'font-medium text-slate-500' }
    if (m.resolved_at) return { text: 'Marked as not sent', className: bad }
    const why = m.channel === 'instagram' && m.delivery_error ? `: ${m.delivery_error}` : ''
    return { text: `Not sent${why}`, className: bad }
  }
  if (m.status === 'uncertain' || m.needs_check) {
    const why = m.channel === 'instagram' && m.delivery_error ? `: ${m.delivery_error}` : ''
    return { text: `Not confirmed${why}`, className: 'font-medium text-amber-700' }
  }
  if (m.status === 'sending') return { text: 'Sending…', className: '' }
  if (m.resolved_at) return { text: 'Marked as sent', className: '' }
  return null
}

/** Records what a person found out about an unconfirmed message. It never sends. */
function CheckSend({
  channel,
  onAnswer,
}: {
  channel: string | null
  onAnswer: (outcome: 'sent' | 'not_sent') => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyNow = useRef(false)

  async function answer(outcome: 'sent' | 'not_sent') {
    if (busyNow.current) return
    busyNow.current = true
    setBusy(true)
    setError(null)
    try {
      await onAnswer(outcome)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save your answer.')
    } finally {
      busyNow.current = false
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
      <p>
        This may or may not have reached the customer.{' '}
        {channel === 'instagram' ? 'Open this chat in Instagram' : 'Check your messaging provider'}, then record what
        happened. OpenLevel will not send it again.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void answer('sent')}>
          It was sent
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void answer('not_sent')}>
          It was not sent
        </Button>
      </div>
      {error ? <p className="mt-2 text-rose-700">{error}</p> : null}
    </div>
  )
}

/** Takes back an Instagram reply the relay has not taken yet. It never sends. */
function CancelQueued({ onCancel }: { onCancel: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyNow = useRef(false)

  async function cancel() {
    if (busyNow.current) return
    busyNow.current = true
    setBusy(true)
    setError(null)
    try {
      await onCancel()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not cancel it.')
    } finally {
      busyNow.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void cancel()} className="font-medium text-slate-600 underline">
        Cancel
      </button>
      {error ? <span className="text-rose-700">{error}</span> : null}
    </>
  )
}

/** What a customer texted. OpenLevel fetches it from Twilio for the signed-in person. */
function Files({ message, locationId }: { message: Message; locationId: string }) {
  return (message.attachments ?? []).map((file, n) => {
    const address = `/api/loc/${locationId}/conversations/${message.conversation_id}/messages/${message.id}/files/${n}`
    const picture = file.contentType?.startsWith('image/')
    return (
      <a key={n} href={address} target="_blank" rel="noreferrer" className="mt-1 block underline">
        {picture ? <img src={address} alt="Picture in this conversation" loading="lazy" className="max-h-64 rounded-lg" /> : 'Open the file'}
      </a>
    )
  })
}

function Bubble({
  message,
  locationId,
  onAnswer,
  onCancel,
}: {
  message: Message
  locationId: string
  onAnswer: (outcome: 'sent' | 'not_sent') => Promise<void>
  onCancel: () => Promise<void>
}) {
  const outbound = message.direction === 'outbound'
  const isAgent = message.author_type === 'agent'
  const label = statusLabel(message)
  const unsent = label !== null && message.status !== 'sent'

  return (
    <div data-message={message.id} className={cn('flex w-full', outbound ? 'justify-end' : 'justify-start')}>
      <div className={cn('max-w-[72%]', outbound ? 'items-end' : 'items-start')}>
        <div
          className={cn(
            'rounded-2xl px-4 py-2.5 text-sm shadow-sm',
            outbound
              ? unsent
                ? 'border border-dashed border-brand-400 bg-brand-50 text-brand-900'
                : 'bg-brand-600 text-white'
              : 'border border-slate-200 bg-white text-slate-800',
          )}
        >
          {message.body}
          <Files message={message} locationId={locationId} />
        </div>
        <div
          className={cn(
            'mt-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-400',
            outbound ? 'justify-end' : 'justify-start',
          )}
        >
          {isAgent ? (
            <span className="inline-flex items-center gap-0.5 font-medium text-brand-600">
              <Sparkles className="h-3 w-3" /> AI
            </span>
          ) : null}
          {label ? <span className={label.className}>{label.text}</span> : null}
          <span>{relativeTime(message.created_at)}</span>
          {message.status === 'queued' ? <CancelQueued onCancel={onCancel} /> : null}
        </div>
        {message.needs_check ? <CheckSend channel={message.channel} onAnswer={onAnswer} /> : null}
      </div>
    </div>
  )
}

/** The message transcript for one conversation, auto-scrolled to the latest. */
export function Thread({
  locationId,
  conversationId,
  messages,
  onChanged,
}: {
  locationId: string
  conversationId: string
  messages: Message[]
  onChanged: () => void
}) {
  async function answer(messageId: string, outcome: 'sent' | 'not_sent') {
    try {
      await api.resolveMessage(locationId, conversationId, messageId, outcome)
    } finally {
      onChanged()
    }
  }

  async function cancel(messageId: string) {
    try {
      await api.cancelMessage(locationId, conversationId, messageId)
    } finally {
      onChanged()
    }
  }

  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  return (
    <div className="ol-scroll min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50 px-6 py-5">
      {messages.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-400">No messages yet.</p>
      ) : (
        messages.map((m) => (
          <Bubble
            key={m.id}
            message={m}
            locationId={locationId}
            onAnswer={(o) => answer(m.id, o)}
            onCancel={() => cancel(m.id)}
          />
        ))
      )}
      <div ref={endRef} />
    </div>
  )
}

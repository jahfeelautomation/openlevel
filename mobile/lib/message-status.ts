/** What to tell the operator about an outbound message. Uses the same words as the web app's Thread.tsx. */
export function messageStatusLabel(message: {
  direction?: string
  status?: string | null
  needs_check?: boolean
  resolved_at?: string | null
}): string | null {
  if (message.direction !== 'outbound') return null
  if (message.status === 'draft') return 'Old draft, never sent'
  if (message.status === 'queued') return 'Waiting to send'
  if (message.status === 'failed') return message.resolved_at ? 'Marked as not sent' : 'Not sent'
  if (message.status === 'uncertain' || message.needs_check) return 'Not confirmed'
  if (message.status === 'sending') return 'Sending…'
  if (message.resolved_at) return 'Marked as sent'
  return null
}

/** The error for an answer that was not OK. `status` lets a screen tell "refused" from "not sure". */
export function refusal(status: number, answer: { error?: unknown } | null): Error & { status: number } {
  const reason = answer?.error
  const message = typeof reason === 'string' && reason ? reason : status === 400 ? 'OpenLevel could not accept that. Check what you typed.' : 'An error occurred'
  return Object.assign(new Error(message), { status })
}

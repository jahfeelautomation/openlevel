/** How long to wait for a provider before calling the send uncertain. */
const SEND_TIMEOUT_MS = 15_000

/** Provider answers that mean it did not accept the message. Nothing else proves that. */
const REFUSED = new Set([400, 401, 403, 404, 413, 422, 429])

/** A provider answered with an error status. The message never includes a credential. */
export class ProviderError extends Error {
  constructor(
    provider: string,
    readonly status: number,
  ) {
    super(`${provider} send failed: ${status}`)
  }
}

export type ProviderCall<T> =
  | { status: 'sent'; value: T }
  | { status: 'failed'; error: ProviderError }
  | { status: 'uncertain' }

/**
 * Call a provider once and sort the answer. Never throws and never retries. Only
 * a clear refusal is `failed`. A timeout, a lost connection or an unclear answer
 * is `uncertain`, because the message may have gone out.
 */
export async function callProviderOnce<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<ProviderCall<T>> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new Error('the provider did not answer in time'))
      }, timeoutMs)
    })
    return { status: 'sent', value: await Promise.race([call(abort.signal), timeout]) }
  } catch (error) {
    if (error instanceof ProviderError && REFUSED.has(error.status)) return { status: 'failed', error }
    return { status: 'uncertain' }
  } finally {
    clearTimeout(timer)
  }
}

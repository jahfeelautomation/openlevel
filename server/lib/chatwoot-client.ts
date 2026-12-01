/**
 * Outbound Chatwoot adapter. fetch is injected (defaults to global) so the
 * adapter is unit-testable without network. Non-2xx throws a ChatwootSendError
 * so the caller can tell a clear refusal from an uncertain result.
 */

export class ChatwootSendError extends Error {
  constructor(readonly status: number) {
    super(`chatwoot send failed: ${status}`)
  }
}

export interface ChatwootSendParams {
  baseUrl: string
  accountId: string
  conversationId: string
  token: string
  content: string
  /** Cancels the request when the caller stops waiting. */
  signal?: AbortSignal
}

export async function sendChatwootMessage(
  params: ChatwootSendParams,
  fetchImpl: typeof fetch = fetch,
): Promise<{ externalId: string }> {
  const url = `${params.baseUrl}/api/v1/accounts/${params.accountId}/conversations/${params.conversationId}/messages`
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      api_access_token: params.token,
    },
    body: JSON.stringify({ content: params.content, message_type: 'outgoing' }),
    signal: params.signal,
  })
  if (!res.ok) throw new ChatwootSendError(res.status)
  const data = (await res.json()) as { id?: number | string }
  return { externalId: String(data.id ?? '') }
}

import type { MetaApp } from './meta-config'

/**
 * Every call OpenLevel makes to Meta for the inbox. All are reads except one: signing a Page up for message
 * deliveries. There is no call that sends a message (workflows/social-inbox/CONTEXT.md rule 1).
 */
export const GRAPH_VERSION = 'v27.0'
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const TIMEOUT_MS = 10_000

/** Meta's own error code, or null when it did not answer properly. Never carries a URL, which can hold a secret. */
export class MetaError extends Error {
  constructor(readonly code: number | null) {
    super(code === null ? 'Meta did not answer properly' : `Meta error ${code}`)
  }
}
/** The sign-in expired or was taken back. */
export const isSignedOut = (e: unknown) => e instanceof MetaError && e.code === 190
/** Meta says this app may not do this. */
export const isNotAllowed = (e: unknown) =>
  e instanceof MetaError && e.code !== null && (e.code === 10 || (e.code >= 200 && e.code <= 299))

export type MetaChannel = 'instagram' | 'messenger'
export interface MetaPage {
  id: string
  name: string | null
  token: string
  igId: string | null
  igUsername: string | null
}

type Json = Record<string, unknown>
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter((x): x is Json => typeof x === 'object' && x !== null) : []

interface CallOptions {
  token?: string
  params?: Record<string, string>
  json?: Json
  signal?: AbortSignal
}

export class MetaGraph {
  constructor(private fetchImpl: typeof fetch = fetch) {}

  private async call(path: string, opts: CallOptions): Promise<Json> {
    const query = opts.params ? `?${new URLSearchParams(opts.params)}` : ''
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    let ok: boolean
    let body: Json | null
    try {
      const res = await this.fetchImpl(`${GRAPH}${path}${query}`, {
        method: opts.json ? 'POST' : 'GET',
        headers: {
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.json ? { 'content-type': 'application/json' } : {}),
        },
        body: opts.json ? JSON.stringify(opts.json) : undefined,
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      })
      ok = res.ok
      body = (await res.json()) as Json | null
    } catch {
      throw new MetaError(null)
    }
    const error = body?.error as { code?: unknown } | undefined
    if (error || !ok || !body) throw new MetaError(typeof error?.code === 'number' ? error.code : null)
    return body
  }

  /** The code Facebook sent back, traded for a long-lived sign-in. */
  async exchangeCode(app: MetaApp, code: string, redirectUri: string): Promise<string> {
    const trade = async (params: Record<string, string>) => {
      const r = await this.call('/oauth/access_token', {
        params: { client_id: app.appId, client_secret: app.appSecret, ...params },
      })
      const token = text(r.access_token)
      if (!token) throw new MetaError(null)
      return token
    }
    const short = await trade({ redirect_uri: redirectUri, code })
    return trade({ grant_type: 'fb_exchange_token', fb_exchange_token: short })
  }

  async grantedPermissions(userToken: string): Promise<Set<string>> {
    const r = await this.call('/me/permissions', { token: userToken })
    return new Set(list(r.data).filter((p) => p.status === 'granted').map((p) => String(p.permission)))
  }

  async pages(userToken: string): Promise<MetaPage[]> {
    const r = await this.call('/me/accounts', {
      token: userToken,
      params: { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100' },
    })
    return list(r.data).flatMap((p) => {
      const ig = p.instagram_business_account as Json | undefined
      const id = text(p.id)
      const token = text(p.access_token)
      return id && token ? [{ id, name: text(p.name), token, igId: text(ig?.id), igUsername: text(ig?.username) }] : []
    })
  }

  /** The deliveries this Page sends to our app today. Null when it sends us none. */
  async signedUpFields(pageId: string, pageToken: string, appId: string): Promise<string[] | null> {
    const r = await this.call(`/${encodeURIComponent(pageId)}/subscribed_apps`, { token: pageToken })
    const ours = list(r.data).find((a) => String(a.id) === appId)
    if (!ours) return null
    return Array.isArray(ours.subscribed_fields) ? ours.subscribed_fields.map(String) : []
  }

  /** Replaces the Page's list of deliveries to our app, so the caller passes the whole list. */
  async signUp(pageId: string, pageToken: string, fields: string[]): Promise<void> {
    await this.call(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
      token: pageToken,
      json: { subscribed_fields: fields },
    })
  }

  async person(channel: MetaChannel, personId: string, pageToken: string, signal?: AbortSignal) {
    const fields = channel === 'instagram' ? 'name,username' : 'first_name,last_name'
    const r = await this.call(`/${encodeURIComponent(personId)}`, { token: pageToken, params: { fields }, signal })
    if (channel === 'instagram') return { handle: text(r.username), name: text(r.name) }
    return { handle: null, name: [text(r.first_name), text(r.last_name)].filter(Boolean).join(' ') || null }
  }
}

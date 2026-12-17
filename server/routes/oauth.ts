import { createHmac, timingSafeEqual } from 'node:crypto'
import { type Context, Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { cors } from 'hono/cors'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { publicOrigin } from '../lib/public-origin'
import { SlidingWindowRateLimiter } from '../lib/rate-limit'
import { readSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { type OAuthClient, OAuthRepo, pkceMatches } from '../repos/oauth-repo'
import { OperatorsRepo } from '../repos/operators-repo'

/**
 * OAuth 2.1 authorization server for the hosted MCP connector (/api/mcp), so
 * Claude or ChatGPT can connect to OpenLevel with no password: the person signs
 * in with Google (or an existing OpenLevel session) and approves on a consent page.
 *
 *   /.well-known/oauth-protected-resource[/api/mcp]  where to sign in for /api/mcp
 *   /.well-known/oauth-authorization-server          endpoints below
 *   POST /api/oauth/register    dynamic client registration (public clients, PKCE)
 *   GET  /api/oauth/authorize   sign-in, then a consent page; never issues a code on GET
 *   POST /api/oauth/authorize   the consent decision (session cookie + CSRF token)
 *   POST /api/oauth/token       authorization_code (PKCE S256) and refresh_token grants
 *   POST /api/oauth/revoke      ends a token's whole grant
 *
 * Anyone may register a client and redirect URI, so the consent page is the
 * boundary: it names the app and where it sends the person back to.
 */
export interface OAuthDeps {
  db: Database
  sessionSecret: string
  googleClientId?: string
  now?: () => number
}

export const MCP_PATH = '/api/mcp'
const SCOPE = 'openlevel'

export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string)

/** A redirect URI may be https anywhere, or http only on this machine (local tools such as MCP Inspector). */
export function allowedRedirectUri(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.hash) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

function clientIp(c: Context): string {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
}

interface AuthorizeParams {
  response_type: string
  client_id: string
  redirect_uri: string
  code_challenge: string
  code_challenge_method: string
  state: string
  scope: string
  resource: string
}

const PARAM_KEYS: (keyof AuthorizeParams)[] = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
]

function readParams(source: Record<string, unknown>): AuthorizeParams {
  const out = {} as AuthorizeParams
  for (const k of PARAM_KEYS) {
    const v = source[k]
    out[k] = typeof v === 'string' ? v : ''
  }
  return out
}

function page(title: string, body: string, extraHead = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>${extraHead}
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f7f9;color:#111;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border-radius:14px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:32px;max-width:420px;width:calc(100% - 48px)}
h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;color:#333}.muted{color:#666;font-size:14px}
.row{display:flex;gap:12px;margin-top:24px}button{flex:1;font-size:16px;padding:12px;border-radius:10px;border:1px solid #ccc;background:#fff;cursor:pointer}
button.primary{background:#111;color:#fff;border-color:#111}#err{color:#b00020}</style></head>
<body><main>${body}</main></body></html>`
}

export function oauthRoute(deps: OAuthDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const clock = () => deps.now?.() ?? Date.now()
  const repo = new OAuthRepo(deps.db, clock)
  const operators = new OperatorsRepo(deps.db)
  const registerLimiter = new SlidingWindowRateLimiter(20, 60 * 60_000)
  const tokenLimiter = new SlidingWindowRateLimiter(60, 60_000)

  const csrfFor = (operatorId: string, p: AuthorizeParams) =>
    createHmac('sha256', deps.sessionSecret)
      .update(['mcp-consent', operatorId, p.client_id, p.redirect_uri, p.code_challenge].join('\n'))
      .digest('base64url')

  const sendBack = (c: Context, p: AuthorizeParams, params: Record<string, string>) => {
    const url = new URL(p.redirect_uri)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    if (p.state) url.searchParams.set('state', p.state)
    url.searchParams.set('iss', publicOrigin(c))
    return c.redirect(url.toString(), 302)
  }

  const noFrames = (c: Context) => {
    c.header('X-Frame-Options', 'DENY')
    c.header('Content-Security-Policy', "frame-ancestors 'none'")
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
  }

  /** Checks client, redirect URI and PKCE. A bad client or redirect URI is shown here, never redirected to. */
  async function validate(
    c: Context,
    p: AuthorizeParams,
  ): Promise<{ client: OAuthClient } | { response: Response }> {
    const client = p.client_id ? await repo.getClient(p.client_id) : undefined
    if (!client || !client.redirect_uris.includes(p.redirect_uri)) {
      noFrames(c)
      return {
        response: c.html(
          page('Connection problem', '<h1>This connection link is not valid</h1><p>Start the connection again from the app.</p>'),
          400,
        ),
      }
    }
    if (p.response_type !== 'code') return { response: sendBack(c, p, { error: 'unsupported_response_type' }) }
    if (p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) {
      return { response: sendBack(c, p, { error: 'invalid_request', error_description: 'PKCE S256 is required' }) }
    }
    const origin = publicOrigin(c)
    if (p.resource && p.resource !== `${origin}${MCP_PATH}` && p.resource !== origin) {
      return { response: sendBack(c, p, { error: 'invalid_target' }) }
    }
    return { client }
  }

  // Discovery. CORS open: these are public documents, and browser-based MCP clients read them.
  const openCors = cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type', 'MCP-Protocol-Version'] })
  const protectedResource = (c: Context) =>
    c.json({
      resource: `${publicOrigin(c)}${MCP_PATH}`,
      authorization_servers: [publicOrigin(c)],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'OpenLevel',
    })
  const authServer = (c: Context) => {
    const o = publicOrigin(c)
    return c.json({
      issuer: o,
      authorization_endpoint: `${o}/api/oauth/authorize`,
      token_endpoint: `${o}/api/oauth/token`,
      registration_endpoint: `${o}/api/oauth/register`,
      revocation_endpoint: `${o}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [SCOPE],
      authorization_response_iss_parameter_supported: true,
    })
  }
  for (const path of ['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${MCP_PATH}`]) {
    app.use(path, openCors)
    app.get(path, protectedResource)
  }
  for (const path of ['/.well-known/oauth-authorization-server', `/.well-known/oauth-authorization-server${MCP_PATH}`]) {
    app.use(path, openCors)
    app.get(path, authServer)
  }

  app.use('/api/oauth/register', openCors)
  app.post('/api/oauth/register', async (c) => {
    const verdict = registerLimiter.check(clientIp(c), clock())
    if (!verdict.allowed) return c.json({ error: 'too many registrations' }, 429)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const uris = body?.redirect_uris
    if (
      !Array.isArray(uris) ||
      uris.length < 1 ||
      uris.length > 5 ||
      !uris.every((u) => typeof u === 'string' && u.length <= 2000 && allowedRedirectUri(u))
    ) {
      return c.json(
        { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be 1 to 5 https URLs (http only for localhost)' },
        400,
      )
    }
    const rawName = typeof body?.client_name === 'string' ? body.client_name.trim() : ''
    const name = (rawName || new URL(uris[0] as string).hostname).slice(0, 100)
    const client = await repo.registerClient(name, uris as string[])
    return c.json(
      {
        client_id: client.id,
        client_id_issued_at: Math.floor(clock() / 1000),
        client_name: client.name,
        redirect_uris: client.redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    )
  })

  app.get('/api/oauth/authorize', async (c) => {
    const p = readParams(c.req.query())
    const checked = await validate(c, p)
    if ('response' in checked) return checked.response
    noFrames(c)

    const session = readSession(getCookie(c, SESSION_COOKIE), deps.sessionSecret, { now: clock() })
    const operator = session ? await operators.getById(session.operatorId) : undefined
    if (!operator) {
      if (!deps.googleClientId) {
        return c.html(
          page(
            'Sign in to OpenLevel',
            `<h1>Sign in to OpenLevel first</h1><p>Open <a href="/" target="_blank" rel="noopener">OpenLevel</a> in this browser, sign in, then come back and reload this page.</p>`,
          ),
        )
      }
      const head = '<script src="https://accounts.google.com/gsi/client" async defer></script>'
      const body = `<h1>Connect ${escapeHtml(checked.client.name)} to OpenLevel</h1>
<p>Sign in with the Google account you use for OpenLevel.</p>
<div id="g_id_onload" data-client_id="${escapeHtml(deps.googleClientId)}" data-callback="olSignedIn" data-auto_prompt="false"></div>
<div class="g_id_signin" data-type="standard" data-size="large" data-text="signin_with" data-shape="pill"></div>
<p id="err"></p>
<script>
function olSignedIn(r){fetch('/api/auth/google',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:r.credential})})
.then(function(res){if(res.ok){location.reload()}else{return res.json().then(function(b){document.getElementById('err').textContent=(b&&b.error)||'Sign-in failed.'})}})
.catch(function(){document.getElementById('err').textContent='Sign-in failed. Check your connection and try again.'})}
</script>`
      return c.html(page('Sign in to OpenLevel', body, head))
    }

    const backTo = new URL(p.redirect_uri).host
    const hidden = PARAM_KEYS.map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(p[k])}">`).join('')
    const body = `<h1>Allow ${escapeHtml(checked.client.name)} to use OpenLevel?</h1>
<p>It will be able to read and update contacts, notes, tags, tasks and deals in the businesses
<strong>${escapeHtml(operator.email)}</strong> can open. It cannot delete records or send messages.</p>
<p class="muted">You will be sent back to <strong>${escapeHtml(backTo)}</strong>.</p>
<form method="post" action="/api/oauth/authorize">${hidden}
<input type="hidden" name="csrf" value="${csrfFor(operator.id, p)}">
<div class="row"><button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="allow" class="primary">Allow</button></div></form>`
    return c.html(page('Allow access', body))
  })

  app.post('/api/oauth/authorize', async (c) => {
    const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>
    const p = readParams(form)
    const checked = await validate(c, p)
    if ('response' in checked) return checked.response

    const session = readSession(getCookie(c, SESSION_COOKIE), deps.sessionSecret, { now: clock() })
    const operator = session ? await operators.getById(session.operatorId) : undefined
    const given = typeof form.csrf === 'string' ? Buffer.from(form.csrf) : Buffer.alloc(0)
    const expected = operator ? Buffer.from(csrfFor(operator.id, p)) : Buffer.alloc(1)
    if (!operator || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      noFrames(c)
      return c.html(page('Try again', '<h1>That approval expired</h1><p>Start the connection again from the app.</p>'), 403)
    }
    if (form.decision !== 'allow') return sendBack(c, p, { error: 'access_denied' })

    const code = await repo.createCode({
      clientId: checked.client.id,
      operatorId: operator.id,
      redirectUri: p.redirect_uri,
      codeChallenge: p.code_challenge,
    })
    return sendBack(c, p, { code })
  })

  const readForm = async (c: Context): Promise<Record<string, string>> => {
    const type = c.req.header('content-type') ?? ''
    const raw = type.includes('application/json')
      ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
      : ((await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>)
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v
    return out
  }

  app.use('/api/oauth/token', openCors)
  app.post('/api/oauth/token', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!tokenLimiter.check(clientIp(c), clock()).allowed) return c.json({ error: 'slow_down' }, 429)
    const f = await readForm(c)
    const bad = (error: string, description?: string) =>
      c.json(description ? { error, error_description: description } : { error }, 400)

    if (f.grant_type === 'authorization_code') {
      if (!f.code || !f.code_verifier || !f.client_id || !f.redirect_uri) return bad('invalid_request')
      const row = await repo.redeemCode(f.code)
      if (!row || row.expired) return bad('invalid_grant', 'code is invalid or expired')
      if (row.client_id !== f.client_id || row.redirect_uri !== f.redirect_uri) return bad('invalid_grant')
      if (!pkceMatches(f.code_verifier, row.code_challenge)) return bad('invalid_grant', 'PKCE check failed')
      return c.json({ ...(await repo.issueTokens(row.client_id, row.operator_id)), scope: SCOPE })
    }
    if (f.grant_type === 'refresh_token') {
      if (!f.refresh_token || !f.client_id) return bad('invalid_request')
      const tokens = await repo.refresh(f.refresh_token, f.client_id)
      if (!tokens) return bad('invalid_grant')
      return c.json({ ...tokens, scope: SCOPE })
    }
    return bad('unsupported_grant_type')
  })

  app.use('/api/oauth/revoke', openCors)
  app.post('/api/oauth/revoke', async (c) => {
    const f = await readForm(c)
    if (f.token) await repo.revokeToken(f.token)
    return c.body(null, 200)
  })

  return app
}

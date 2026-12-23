import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { type Context, Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { GoogleIdTokenVerifier } from '../lib/google-id-token'
import { publicOrigin } from '../lib/public-origin'
import { SlidingWindowRateLimiter } from '../lib/rate-limit'
import { createSession } from '../lib/session'
import { OAuthRepo, pkceMatches } from '../repos/oauth-repo'
import { OperatorsRepo } from '../repos/operators-repo'

/**
 * Sign-in for the OpenLevel phone app (mobile/).
 *
 *   GET  /api/auth/mobile/google    sends the phone's browser to Google
 *   POST /api/auth/mobile/callback  Google posts the ID token here; the app gets a one-time code
 *   POST /api/auth/mobile/token     code + PKCE verifier -> session token + refresh token
 *   POST /api/auth/mobile/refresh   refresh token -> a new pair
 *
 * No session token is ever put in a link: another app can claim openlevel://, but the
 * code is useless without the verifier, which never leaves the phone.
 * Signing out uses POST /api/oauth/revoke with the refresh token.
 */
export const APP_CLIENT_ID = 'openlevel_app'
export const APP_REDIRECT = 'openlevel://auth'
export const MOBILE_CALLBACK_PATH = '/api/auth/mobile/callback'
const STATE_TTL_MS = 10 * 60_000

export interface MobileAuthDeps {
  db: Database
  sessionSecret: string
  googleClientId?: string
  verifyGoogleIdToken?: GoogleIdTokenVerifier
  now?: () => number
}

/** Issues the app's refresh token. Its client row has no redirect URIs, so it can never be used for the MCP consent page. */
export async function issueAppRefreshToken(db: Database, operatorId: string, now?: () => number): Promise<string> {
  await db.query(
    `INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING`,
    [APP_CLIENT_ID, 'OpenLevel app', []],
  )
  return (await new OAuthRepo(db, now).issueTokens(APP_CLIENT_ID, operatorId)).refresh_token
}

interface State {
  challenge: string
  state: string
  nonce: string
  exp: number
}

function signState(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(`app-google-state\n${payload}`).digest('base64url')
}

function writeState(s: State, secret: string): string {
  const payload = Buffer.from(JSON.stringify(s), 'utf8').toString('base64url')
  return `${payload}.${signState(payload, secret)}`
}

function readState(raw: string, secret: string, now: number): State | null {
  const [payload, mac, extra] = raw.split('.')
  if (!payload || !mac || extra !== undefined) return null
  const expected = Buffer.from(signState(payload, secret))
  const given = Buffer.from(mac)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as State
    return s.exp > now ? s : null
  } catch {
    return null
  }
}

const clientIp = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'

export function mobileAuthRoute(deps: MobileAuthDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const clock = () => deps.now?.() ?? Date.now()
  const repo = new OAuthRepo(deps.db, clock)
  const operators = new OperatorsRepo(deps.db)
  const limiter = new SlidingWindowRateLimiter(60, 60_000)

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    if (!limiter.check(clientIp(c), clock()).allowed) return c.json({ error: 'too many attempts' }, 429)
    await next()
  })

  app.get('/google', (c) => {
    if (!deps.googleClientId || !deps.verifyGoogleIdToken) return c.json({ error: 'google sign-in not set up' }, 503)
    const challenge = c.req.query('code_challenge') ?? ''
    const state = c.req.query('state') ?? ''
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) {
      return c.json({ error: 'invalid request' }, 400)
    }
    const nonce = randomBytes(16).toString('base64url')
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: deps.googleClientId,
      redirect_uri: `${publicOrigin(c)}${MOBILE_CALLBACK_PATH}`,
      response_type: 'id_token',
      response_mode: 'form_post',
      scope: 'openid email',
      prompt: 'select_account',
      nonce,
      state: writeState({ challenge, state, nonce, exp: clock() + STATE_TTL_MS }, deps.sessionSecret),
    }).toString()
    return c.redirect(url.toString(), 302)
  })

  app.post('/callback', async (c) => {
    if (!deps.verifyGoogleIdToken) return c.json({ error: 'google sign-in not set up' }, 503)
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
    const s = typeof form.state === 'string' ? readState(form.state, deps.sessionSecret, clock()) : null
    if (!s) return c.text('This sign-in link has expired. Go back to the OpenLevel app and try again.', 400)
    const back = (params: Record<string, string>) =>
      c.redirect(`${APP_REDIRECT}?${new URLSearchParams({ ...params, state: s.state })}`, 303)

    if (typeof form.id_token !== 'string') return back({ error: 'cancelled' })
    const email = await deps.verifyGoogleIdToken(form.id_token, { nonce: s.nonce })
    // Same rule as the web button: matches an existing operator, never creates one.
    const operator = email ? await operators.findByEmail(email) : undefined
    if (!operator) return back({ error: 'no_access' })
    await deps.db.query(
      `INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING`,
      [APP_CLIENT_ID, 'OpenLevel app', []],
    )
    const code = await repo.createCode({
      clientId: APP_CLIENT_ID,
      operatorId: operator.id,
      redirectUri: APP_REDIRECT,
      codeChallenge: s.challenge,
    })
    return back({ code })
  })

  const readJson = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>

  app.post('/token', async (c) => {
    const { code, code_verifier: verifier } = await readJson(c)
    if (typeof code !== 'string' || typeof verifier !== 'string') return c.json({ error: 'invalid request' }, 400)
    const row = await repo.redeemCode(code)
    if (!row || row.expired || row.client_id !== APP_CLIENT_ID || !pkceMatches(verifier, row.code_challenge)) {
      return c.json({ error: 'Sign-in expired. Try again.' }, 401)
    }
    const operator = await operators.getById(row.operator_id)
    if (!operator) return c.json({ error: 'Sign-in expired. Try again.' }, 401)
    return c.json({
      operator: { id: operator.id, email: operator.email, name: operator.name, role: operator.role },
      token: createSession({ operatorId: operator.id }, deps.sessionSecret, { now: clock() }),
      refreshToken: await issueAppRefreshToken(deps.db, operator.id, clock),
    })
  })

  app.post('/refresh', async (c) => {
    const { refreshToken } = await readJson(c)
    if (typeof refreshToken !== 'string') return c.json({ error: 'invalid request' }, 400)
    const tokens = await repo.refresh(refreshToken, APP_CLIENT_ID)
    const operatorId = tokens && (await repo.operatorForAccessToken(tokens.access_token))
    if (!tokens || !operatorId || !(await operators.getById(operatorId))) {
      if (tokens) await repo.revokeToken(tokens.refresh_token)
      return c.json({ error: 'signed out' }, 401)
    }
    return c.json({
      token: createSession({ operatorId }, deps.sessionSecret, { now: clock() }),
      refreshToken: tokens.refresh_token,
    })
  })

  return app
}

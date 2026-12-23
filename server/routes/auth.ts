import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { GoogleIdTokenVerifier } from '../lib/google-id-token'
import { verifyPassword } from '../lib/password'
import { SlidingWindowRateLimiter } from '../lib/rate-limit'
import { SESSION_TTL_SECONDS, createSession } from '../lib/session'
import { SESSION_COOKIE, operatorAuth } from '../middleware/auth'
import { type Operator, OperatorsRepo } from '../repos/operators-repo'
import { issueAppRefreshToken } from './auth-mobile'

/** Login throttle: at most 10 attempts per IP per minute. Argon2id already
 *  makes each guess expensive; this caps an online brute-force spray. */
const LOGIN_MAX_ATTEMPTS = 10
const LOGIN_WINDOW_MS = 60_000

export interface AuthDeps {
  db: Database
  sessionSecret: string
  /** Set Secure on the session cookie (true in production over HTTPS). */
  secure?: boolean
  /** Injectable clock for deterministic rate-limit tests. */
  now?: () => number
  /** Override the login throttle (tests pin small limits). */
  loginRateLimit?: { max: number; windowMs: number }
  /** Sign in with Google: the public OAuth web client id. Unset => Google
   *  sign-in is off (config says so, the route answers 503). */
  googleClientId?: string
  /** Verifies the Google ID token and returns its verified email (or null). */
  verifyGoogleIdToken?: GoogleIdTokenVerifier
}

/** `client: 'app'` is the phone app: it also gets a refresh token so it stays signed in. */
const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1), client: z.literal('app').optional() })
const googleSchema = z.object({ credential: z.string().min(1).max(8192) })

function publicOperator(o: Operator) {
  return { id: o.id, email: o.email, name: o.name, role: o.role }
}

/** Best-effort client IP for throttling: the first X-Forwarded-For hop set by
 *  the reverse proxy, falling back to a constant so a missing header still
 *  shares one bucket rather than bypassing the limit. */
function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  const fwd = c.req.header('x-forwarded-for')
  return fwd?.split(',')[0]?.trim() || 'unknown'
}

export function authRoute(deps: AuthDeps): Hono<AppEnv> {
  // biome-ignore lint/suspicious/noExplicitAny: Hono context type varies per route
  const startSession = (c: any, operator: Operator, extra: { refreshToken?: string } = {}) => {
    const token = createSession({ operatorId: operator.id }, deps.sessionSecret)
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: deps.secure ?? false,
      maxAge: SESSION_TTL_SECONDS,
    })
    return c.json({ ok: true, operator: publicOperator(operator), token, ...extra })
  }
  const app = new Hono<AppEnv>()
  const operators = new OperatorsRepo(deps.db)
  const clock = () => deps.now?.() ?? Date.now()
  const loginLimiter = new SlidingWindowRateLimiter(
    deps.loginRateLimit?.max ?? LOGIN_MAX_ATTEMPTS,
    deps.loginRateLimit?.windowMs ?? LOGIN_WINDOW_MS,
  )

  app.post('/login', zValidator('json', loginSchema), async (c) => {
    const verdict = loginLimiter.check(clientIp(c), clock())
    if (!verdict.allowed) {
      c.header('Retry-After', String(Math.ceil(verdict.retryAfterMs / 1000)))
      return c.json({ error: 'too many attempts' }, 429)
    }
    const { email, password, client } = c.req.valid('json')
    const operator = await operators.findByEmail(email)
    // Always run verify against a found hash; a generic 401 avoids leaking which
    // half failed (user-enumeration). verifyPassword returns false, never throws.
    if (!operator || !(await verifyPassword(operator.password_hash, password))) {
      return c.json({ error: 'invalid credentials' }, 401)
    }
    if (client === 'app') {
      return startSession(c, operator, { refreshToken: await issueAppRefreshToken(deps.db, operator.id, deps.now) })
    }
    return startSession(c, operator)
  })

  // Sign in with Google: the button's ID token is verified server-side and
  // matched to an EXISTING operator by verified email. Never creates operators;
  // an unknown or unverified email gets the same generic 401 as a bad password.
  app.get('/google-config', (c) => c.json({ clientId: deps.googleClientId ?? null }))

  app.post('/google', zValidator('json', googleSchema), async (c) => {
    if (!deps.googleClientId || !deps.verifyGoogleIdToken) return c.json({ error: 'google sign-in not set up' }, 503)
    const verdict = loginLimiter.check(clientIp(c), clock())
    if (!verdict.allowed) {
      c.header('Retry-After', String(Math.ceil(verdict.retryAfterMs / 1000)))
      return c.json({ error: 'too many attempts' }, 429)
    }
    const email = await deps.verifyGoogleIdToken(c.req.valid('json').credential)
    const operator = email ? await operators.findByEmail(email) : undefined
    if (!operator) return c.json({ error: 'This Google account does not have OpenLevel access.' }, 401)
    return startSession(c, operator)
  })

  app.post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.get('/me', operatorAuth(deps.sessionSecret), async (c) => {
    const operator = await operators.getById(c.get('operatorId'))
    if (!operator) return c.json({ error: 'not found' }, 404)
    return c.json({ operator: publicOperator(operator) })
  })

  return app
}

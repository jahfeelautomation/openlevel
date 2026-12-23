import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, test } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { hashPassword } from '../lib/password'
import { OAuthRepo, REFRESH_TTL_MS } from '../repos/oauth-repo'
import { mobileAuthRoute } from './auth-mobile'

// Phone app sign-in on a real Postgres engine: Google round trip, one-time code with
// PKCE, staying signed in, and signing out.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-secret'
const APP_STATE = 'app-state-0123456789'

async function setup(email: string | null = 'nico@example.invalid') {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_nico','nico@example.invalid','Nico','owner',$1)`,
    [await hashPassword('pw-for-test')],
  )
  const nonces: (string | undefined)[] = []
  const app = createApp({
    db,
    sessionSecret: SECRET,
    webhookSecret: 'wh',
    googleClientId: 'cid',
    verifyGoogleIdToken: async (_t, o) => {
      nonces.push(o?.nonce)
      return email
    },
  })
  const post = (path: string, body: unknown) =>
    app.request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { db, app, post, nonces }
}
type Env = Awaited<ReturnType<typeof setup>>

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const start = (env: Env, challenge: string, state = APP_STATE) =>
  env.app.request(`http://localhost/api/auth/mobile/google?${new URLSearchParams({ code_challenge: challenge, state })}`, {
    headers: { 'x-forwarded-proto': 'https' },
  })

const callback = (env: Env, form: Record<string, string>) =>
  env.app.request('http://localhost/api/auth/mobile/callback', { method: 'POST', body: new URLSearchParams(form) })

async function google(env: Env, challenge: string) {
  const to = new URL((await start(env, challenge)).headers.get('location') as string)
  const res = await callback(env, { id_token: 'x', state: to.searchParams.get('state') as string })
  return { to, res, back: new URL(res.headers.get('location') as string) }
}

const me = (env: Env, token: string) =>
  env.app.request('http://localhost/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })

describe('phone app sign-in', () => {
  test('Google round trip gives a working session and a refresh token, with no token in the link', async () => {
    const env = await setup()
    const { verifier, challenge } = pkce()
    const { to, res, back } = await google(env, challenge)
    expect(to.origin).toBe('https://accounts.google.com')
    expect(to.searchParams.get('redirect_uri')).toBe('https://localhost/api/auth/mobile/callback')
    expect(env.nonces).toEqual([to.searchParams.get('nonce')])
    expect(res.status).toBe(303)
    expect(back.protocol).toBe('openlevel:')
    expect(back.searchParams.get('state')).toBe(APP_STATE)
    expect([...back.searchParams.keys()].sort()).toEqual(['code', 'state'])

    const code = back.searchParams.get('code')
    const ok = await env.post('/api/auth/mobile/token', { code, code_verifier: verifier })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { token: string; operator: { id: string; password_hash?: string } }
    expect(body.operator.id).toBe('op_nico')
    expect(body.operator.password_hash).toBeUndefined()
    expect((await me(env, body.token)).status).toBe(200)
    // single use
    expect((await env.post('/api/auth/mobile/token', { code, code_verifier: verifier })).status).toBe(401)
  })

  test('a stolen code without the verifier is useless', async () => {
    const env = await setup()
    const { back } = await google(env, pkce().challenge)
    const res = await env.post('/api/auth/mobile/token', { code: back.searchParams.get('code'), code_verifier: pkce().verifier })
    expect(res.status).toBe(401)
  })

  test('a Google account with no operator goes back with an error and no code', async () => {
    for (const email of ['stranger@example.invalid', null]) {
      const { back } = await google(await setup(email), pkce().challenge)
      expect(back.searchParams.get('error')).toBe('no_access')
      expect(back.searchParams.get('code')).toBeNull()
    }
  })

  test('forged or missing state never redirects', async () => {
    const env = await setup()
    const to = new URL((await start(env, pkce().challenge)).headers.get('location') as string)
    const good = to.searchParams.get('state') as string
    for (const state of ['', 'junk', `${good}x`, `x${good}`]) {
      const res = await callback(env, { id_token: 'x', state })
      expect(res.status).toBe(400)
      expect(res.headers.get('location')).toBeNull()
    }
    expect((await start(env, 'short')).status).toBe(400)
  })

  test('password sign-in from the app also gets a refresh token; the website does not', async () => {
    const env = await setup()
    const creds = { email: 'nico@example.invalid', password: 'pw-for-test' }
    const web = (await (await env.post('/api/auth/login', creds)).json()) as { refreshToken?: string }
    expect(web.refreshToken).toBeUndefined()
    const app = (await (await env.post('/api/auth/login', { ...creds, client: 'app' })).json()) as { refreshToken: string }
    expect((await env.post('/api/auth/mobile/refresh', { refreshToken: app.refreshToken })).status).toBe(200)
  })

  test('refresh swaps the token, the old one stops working, and revoke signs out', async () => {
    const env = await setup()
    const login = (await (
      await env.post('/api/auth/login', { email: 'nico@example.invalid', password: 'pw-for-test', client: 'app' })
    ).json()) as { refreshToken: string }
    const next = (await (await env.post('/api/auth/mobile/refresh', login)).json()) as { token: string; refreshToken: string }
    expect((await me(env, next.token)).status).toBe(200)
    expect((await env.post('/api/auth/mobile/refresh', login)).status).toBe(401)
    await env.app.request('http://localhost/api/oauth/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token: next.refreshToken }),
    })
    expect((await env.post('/api/auth/mobile/refresh', next)).status).toBe(401)
  })

  test('a connector token or code never becomes an app session, and the app client cannot use the connector page', async () => {
    const env = await setup()
    const repo = new OAuthRepo(env.db)
    const client = await repo.registerClient('Connector', ['https://claude.ai/cb'])
    const tokens = await repo.issueTokens(client.id, 'op_nico')
    expect((await env.post('/api/auth/mobile/refresh', { refreshToken: tokens.refresh_token })).status).toBe(401)
    const { verifier, challenge } = pkce()
    const code = await repo.createCode({
      clientId: client.id,
      operatorId: 'op_nico',
      redirectUri: 'https://claude.ai/cb',
      codeChallenge: challenge,
    })
    expect((await env.post('/api/auth/mobile/token', { code, code_verifier: verifier })).status).toBe(401)

    await google(env, challenge) // creates the app's client row
    for (const redirect_uri of ['openlevel://auth', '']) {
      const q = new URLSearchParams({
        client_id: 'openlevel_app',
        redirect_uri,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      const res = await env.app.request(`http://localhost/api/oauth/authorize?${q}`)
      expect(res.status).toBe(400)
      expect(res.headers.get('location')).toBeNull()
    }
  })

  test('a removed operator and an expired refresh token are both signed out', async () => {
    const env = await setup()
    let now = Date.now()
    const route = mobileAuthRoute({ db: env.db, sessionSecret: SECRET, now: () => now })
    const login = async () =>
      (await (
        await env.post('/api/auth/login', { email: 'nico@example.invalid', password: 'pw-for-test', client: 'app' })
      ).json()) as { refreshToken: string }
    const refresh = (b: unknown) =>
      route.request('/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
    const a = await login()
    now += REFRESH_TTL_MS + 1000
    expect((await refresh(a)).status).toBe(401)
    now = Date.now()
    const b = await login()
    await env.db.query("DELETE FROM operators WHERE id='op_nico'")
    expect((await refresh(b)).status).toBe(401)
  })
})

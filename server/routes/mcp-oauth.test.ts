import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, test } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { allowedRedirectUri } from './oauth'

// The hosted MCP connector end to end on a real Postgres engine (PGlite): register,
// sign-in consent, code for tokens with PKCE, refresh, revoke, and tool calls that
// keep each person inside their own locations.
const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const SECRET = 'test-secret'
const ORIGIN = 'http://localhost'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

async function setup(now?: () => number) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query(
    "INSERT INTO locations (id, name, slug) VALUES ('loc_nsc','NSC','nsc'), ('loc_other','Other','other')",
  )
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op_nico','nico@example.invalid','Nico','owner','x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op_nico','loc_nsc')")
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'wh' })
  const fetchApp = (path: string, init?: RequestInit) => Promise.resolve(app.request(`${ORIGIN}${path}`, init))
  return { db, app, fetchApp, now }
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const sessionCookie = (operatorId = 'op_nico') => `${SESSION_COOKIE}=${createSession({ operatorId }, SECRET)}`

type Env = Awaited<ReturnType<typeof setup>>

async function register(env: Env) {
  const res = await env.fetchApp('/api/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }),
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

function authorizeParams(clientId: string, challenge: string) {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st8',
    scope: 'openlevel',
    resource: `${ORIGIN}/api/mcp`,
  })
}

/** Loads the consent page as a signed-in person and submits Allow. Returns the code. */
async function consent(env: Env, clientId: string, challenge: string, decision = 'allow') {
  const params = authorizeParams(clientId, challenge)
  const page = await env.fetchApp(`/api/oauth/authorize?${params}`, { headers: { cookie: sessionCookie() } })
  expect(page.status).toBe(200)
  const html = await page.text()
  const csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1]
  expect(csrf).toBeTruthy()
  params.set('csrf', csrf as string)
  params.set('decision', decision)
  const res = await env.fetchApp('/api/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: sessionCookie() },
    body: params.toString(),
  })
  expect(res.status).toBe(302)
  return new URL(res.headers.get('location') as string)
}

async function exchange(env: Env, clientId: string, code: string, verifier: string) {
  return env.fetchApp('/api/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }).toString(),
  })
}

async function connect(env: Env) {
  const clientId = await register(env)
  const { verifier, challenge } = pkce()
  const back = await consent(env, clientId, challenge)
  const res = await exchange(env, clientId, back.searchParams.get('code') as string, verifier)
  expect(res.status).toBe(200)
  return { clientId, tokens: (await res.json()) as { access_token: string; refresh_token: string } }
}

const rpc = (env: Env, token: string, method: string, params?: unknown, id: number | undefined = 1) =>
  env.fetchApp('/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })

describe('discovery', () => {
  test('an unauthenticated MCP call points the client at the sign-in metadata', async () => {
    const env = await setup()
    const res = await env.fetchApp('/api/mcp', { method: 'POST', body: '{}' })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`,
    )
    const prm = await (await env.fetchApp('/.well-known/oauth-protected-resource/api/mcp')).json()
    expect(prm).toMatchObject({ resource: `${ORIGIN}/api/mcp`, authorization_servers: [ORIGIN] })
    const as = await (await env.fetchApp('/.well-known/oauth-authorization-server')).json()
    expect(as).toMatchObject({
      issuer: ORIGIN,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      code_challenge_methods_supported: ['S256'],
    })
  })

  test('redirect URIs must be https, or http on this machine only', () => {
    expect(allowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(allowedRedirectUri('http://localhost:6274/oauth/callback')).toBe(true)
    expect(allowedRedirectUri('http://evil.example/cb')).toBe(false)
    expect(allowedRedirectUri('javascript:alert(1)')).toBe(false)
  })
})

describe('sign-in and consent', () => {
  test('no session: the page asks to sign in and issues nothing', async () => {
    const env = await setup()
    const clientId = await register(env)
    const res = await env.fetchApp(`/api/oauth/authorize?${authorizeParams(clientId, pkce().challenge)}`)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('Sign in to OpenLevel first')
    expect(html).not.toContain('name="csrf"')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  test('an unknown redirect URI is shown an error, never redirected to', async () => {
    const env = await setup()
    const clientId = await register(env)
    const params = authorizeParams(clientId, pkce().challenge)
    params.set('redirect_uri', 'https://evil.example/cb')
    const res = await env.fetchApp(`/api/oauth/authorize?${params}`, { headers: { cookie: sessionCookie() } })
    expect(res.status).toBe(400)
    expect(res.headers.get('location')).toBeNull()
  })

  test('a consent POST without the right CSRF token is refused', async () => {
    const env = await setup()
    const clientId = await register(env)
    const params = authorizeParams(clientId, pkce().challenge)
    params.set('csrf', 'forged')
    params.set('decision', 'allow')
    const res = await env.fetchApp('/api/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: sessionCookie() },
      body: params.toString(),
    })
    expect(res.status).toBe(403)
  })

  test('Cancel sends the person back with access_denied and no code', async () => {
    const env = await setup()
    const clientId = await register(env)
    const back = await consent(env, clientId, pkce().challenge, 'deny')
    expect(back.searchParams.get('error')).toBe('access_denied')
    expect(back.searchParams.get('code')).toBeNull()
    expect(back.searchParams.get('state')).toBe('st8')
  })
})

describe('tokens', () => {
  test('a code works once, and only with the matching PKCE verifier', async () => {
    const env = await setup()
    const clientId = await register(env)
    const { verifier, challenge } = pkce()
    const code = (await consent(env, clientId, challenge)).searchParams.get('code') as string
    expect((await exchange(env, clientId, code, pkce().verifier)).status).toBe(400)
    // The failed try used the code up as well.
    expect((await exchange(env, clientId, code, verifier)).status).toBe(400)

    const code2 = (await consent(env, clientId, challenge)).searchParams.get('code') as string
    expect((await exchange(env, clientId, code2, verifier)).status).toBe(200)
    expect((await exchange(env, clientId, code2, verifier)).status).toBe(400)
  })

  test('an expired code is refused', async () => {
    const env = await setup()
    const clientId = await register(env)
    const { verifier, challenge } = pkce()
    const code = (await consent(env, clientId, challenge)).searchParams.get('code') as string
    await env.db.query("UPDATE oauth_codes SET expires_at = now() - interval '1 second'")
    expect((await exchange(env, clientId, code, verifier)).status).toBe(400)
  })

  test('refresh rotates: the old refresh and access tokens stop working', async () => {
    const env = await setup()
    const { clientId, tokens } = await connect(env)
    const refresh = (token: string) =>
      env.fetchApp('/api/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: clientId }).toString(),
      })
    const res = await refresh(tokens.refresh_token)
    expect(res.status).toBe(200)
    const next = (await res.json()) as { access_token: string; refresh_token: string }
    expect((await refresh(tokens.refresh_token)).status).toBe(400)
    expect((await rpc(env, tokens.access_token, 'ping')).status).toBe(401)
    expect((await rpc(env, next.access_token, 'ping')).status).toBe(200)
  })

  test('revoking a token cuts the connection off', async () => {
    const env = await setup()
    const { tokens } = await connect(env)
    await env.fetchApp('/api/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refresh_token }).toString(),
    })
    const res = await rpc(env, tokens.access_token, 'ping')
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })
})

describe('MCP tools', () => {
  test('initialize, list tools, and work only in the locations the person was given', async () => {
    const env = await setup()
    const { tokens } = await connect(env)
    const init = (await (await rpc(env, tokens.access_token, 'initialize', { protocolVersion: '2025-06-18' })).json()) as any
    expect(init.result.protocolVersion).toBe('2025-06-18')
    expect(init.result.capabilities.tools).toBeTruthy()

    const note = await env.fetchApp('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    expect(note.status).toBe(202)

    const tools = (await (await rpc(env, tokens.access_token, 'tools/list')).json()) as any
    const names = tools.result.tools.map((t: { name: string }) => t.name)
    expect(names).toContain('list_locations')
    expect(names.some((n: string) => /delete|send/.test(n))).toBe(false)

    const locs = (await (await rpc(env, tokens.access_token, 'tools/call', { name: 'list_locations', arguments: {} })).json()) as any
    expect(locs.result.isError).toBeUndefined()
    const listed = JSON.parse(locs.result.content[0].text).locations.map((l: { id: string }) => l.id)
    expect(listed).toEqual(['loc_nsc'])

    const created = (await (
      await rpc(env, tokens.access_token, 'tools/call', {
        name: 'create_contact',
        arguments: { location: 'loc_nsc', name: 'Pat Lee', phone: '+14805550100' },
      })
    ).json()) as any
    expect(created.result.isError).toBeUndefined()

    const found = (await (
      await rpc(env, tokens.access_token, 'tools/call', {
        name: 'search_contacts',
        arguments: { location: 'loc_nsc', query: 'pat' },
      })
    ).json()) as any
    expect(JSON.parse(found.result.content[0].text).contacts).toHaveLength(1)

    const blocked = (await (
      await rpc(env, tokens.access_token, 'tools/call', { name: 'search_contacts', arguments: { location: 'loc_other' } })
    ).json()) as any
    expect(blocked.result.isError).toBe(true)
    expect(blocked.result.content[0].text).toContain('403')

    const bad = (await (await rpc(env, tokens.access_token, 'tools/call', { name: 'add_tag', arguments: {} })).json()) as any
    expect(bad.result.isError).toBe(true)
  })

  test('GET on the MCP endpoint is not offered', async () => {
    const env = await setup()
    expect((await env.fetchApp('/api/mcp')).status).toBe(405)
  })
})

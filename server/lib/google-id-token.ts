import { createPublicKey, createVerify } from 'node:crypto'
type JsonWebKey = Record<string, unknown>

/**
 * Verifies a Google Identity Services ID token (the `credential` the Sign in
 * with Google button returns) with no extra dependency: RS256 signature against
 * Google's published keys (cached), then iss/aud/exp/email_verified. Returns the
 * verified, lowercased email, or null for anything that fails. Never throws.
 */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com'])
const KEY_CACHE_MS = 60 * 60 * 1000
const CLOCK_SKEW_S = 60

/** `nonce`, when given, must match the token's own nonce (redirect sign-in from the phone app). */
export type GoogleIdTokenVerifier = (idToken: string, opts?: { nonce?: string }) => Promise<string | null>

type Jwk = JsonWebKey & { kid?: string }

function b64urlJson(part: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

export function createGoogleIdTokenVerifier(opts: {
  clientId: string
  fetchKeys?: () => Promise<Jwk[]>
  now?: () => number
}): GoogleIdTokenVerifier {
  const fetchKeys =
    opts.fetchKeys ??
    (async () => {
      const r = await fetch(GOOGLE_CERTS_URL)
      if (!r.ok) throw new Error(`google certs ${r.status}`)
      return ((await r.json()) as { keys: Jwk[] }).keys
    })
  const now = () => opts.now?.() ?? Date.now()
  let cache: { keys: Jwk[]; at: number } | null = null

  async function keyFor(kid: string): Promise<Jwk | undefined> {
    if (!cache || now() - cache.at > KEY_CACHE_MS || !cache.keys.some((k) => k.kid === kid)) {
      cache = { keys: await fetchKeys(), at: now() }
    }
    return cache.keys.find((k) => k.kid === kid)
  }

  return async (idToken, check = {}) => {
    try {
      const parts = idToken.split('.')
      if (parts.length !== 3) return null
      const [h, p, s] = parts as [string, string, string]
      const header = b64urlJson(h)
      const claims = b64urlJson(p)
      if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return null
      const jwk = await keyFor(header.kid)
      if (!jwk) return null
      const verifier = createVerify('RSA-SHA256')
      verifier.update(`${h}.${p}`)
      if (!verifier.verify(createPublicKey({ key: jwk, format: 'jwk' } as unknown as Parameters<typeof createPublicKey>[0]), Buffer.from(s, 'base64url'))) return null

      const nowS = Math.floor(now() / 1000)
      if (!GOOGLE_ISSUERS.has(String(claims.iss))) return null
      if (claims.aud !== opts.clientId) return null
      if (check.nonce !== undefined && claims.nonce !== check.nonce) return null
      if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < nowS) return null
      if (claims.email_verified !== true && claims.email_verified !== 'true') return null
      if (typeof claims.email !== 'string' || !claims.email) return null
      return claims.email.toLowerCase()
    } catch {
      return null
    }
  }
}

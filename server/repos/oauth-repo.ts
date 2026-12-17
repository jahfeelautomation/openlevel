import { createHash, randomBytes } from 'node:crypto'
import type { Database } from '../db/database'

/** How long each credential lives. The refresh token slides: every refresh
 *  hands out a fresh one, so a connector in regular use stays signed in. */
export const CODE_TTL_MS = 60_000
export const ACCESS_TTL_MS = 60 * 60_000
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60_000

export interface OAuthClient {
  id: string
  name: string
  redirect_uris: string[]
}

export interface IssuedTokens {
  access_token: string
  refresh_token: string
  token_type: 'Bearer'
  expires_in: number
}

export const hashSecret = (value: string) => createHash('sha256').update(value).digest('hex')
const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge sent at authorize time. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  return createHash('sha256').update(verifier).digest('base64url') === challenge
}

/**
 * OAuth state for the hosted MCP connector. Only hashes of codes and tokens are
 * stored, so a database read never yields a working credential. Codes and refresh
 * tokens are single-use: they are deleted as they are redeemed.
 */
export class OAuthRepo {
  constructor(
    private db: Database,
    private now: () => number = Date.now,
  ) {}

  async registerClient(name: string, redirectUris: string[]): Promise<OAuthClient> {
    const id = `olc_${randomToken(16)}`
    await this.db.query('INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1,$2,$3)', [id, name, redirectUris])
    return { id, name, redirect_uris: redirectUris }
  }

  async getClient(id: string): Promise<OAuthClient | undefined> {
    const rows = await this.db.query<OAuthClient>('SELECT id, name, redirect_uris FROM oauth_clients WHERE id=$1', [id])
    return rows[0]
  }

  async createCode(input: {
    clientId: string
    operatorId: string
    redirectUri: string
    codeChallenge: string
  }): Promise<string> {
    const code = randomToken()
    await this.db.query(
      `INSERT INTO oauth_codes (code_hash, client_id, operator_id, redirect_uri, code_challenge, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [hashSecret(code), input.clientId, input.operatorId, input.redirectUri, input.codeChallenge, new Date(this.now() + CODE_TTL_MS)],
    )
    return code
  }

  /** Takes the code out of the store whatever happens next, so it can never be used twice. */
  async redeemCode(code: string): Promise<
    | { client_id: string; operator_id: string; redirect_uri: string; code_challenge: string; expired: boolean }
    | undefined
  > {
    const rows = await this.db.query<{
      client_id: string
      operator_id: string
      redirect_uri: string
      code_challenge: string
      expires_at: Date | string
    }>(
      'DELETE FROM oauth_codes WHERE code_hash=$1 RETURNING client_id, operator_id, redirect_uri, code_challenge, expires_at',
      [hashSecret(code)],
    )
    const row = rows[0]
    if (!row) return undefined
    return { ...row, expired: new Date(row.expires_at).getTime() <= this.now() }
  }

  async issueTokens(clientId: string, operatorId: string, grantId = `olg_${randomToken(12)}`): Promise<IssuedTokens> {
    const access = `ola_${randomToken()}`
    const refresh = `olr_${randomToken()}`
    const now = this.now()
    await this.db.query(
      `INSERT INTO oauth_tokens (token_hash, kind, grant_id, client_id, operator_id, expires_at) VALUES
         ($1,'access',$3,$4,$5,$6), ($2,'refresh',$3,$4,$5,$7)`,
      [hashSecret(access), hashSecret(refresh), grantId, clientId, operatorId, new Date(now + ACCESS_TTL_MS), new Date(now + REFRESH_TTL_MS)],
    )
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000 }
  }

  /** Swaps a refresh token for a new pair in the same grant. The old refresh token and the
   *  grant's older access tokens stop working. */
  async refresh(refreshToken: string, clientId: string): Promise<IssuedTokens | undefined> {
    const rows = await this.db.query<{ grant_id: string; client_id: string; operator_id: string; expires_at: Date | string }>(
      `DELETE FROM oauth_tokens WHERE token_hash=$1 AND kind='refresh' RETURNING grant_id, client_id, operator_id, expires_at`,
      [hashSecret(refreshToken)],
    )
    const row = rows[0]
    if (!row) return undefined
    if (row.client_id !== clientId || new Date(row.expires_at).getTime() <= this.now()) {
      await this.revokeGrant(row.grant_id)
      return undefined
    }
    await this.db.query(`DELETE FROM oauth_tokens WHERE grant_id=$1 AND kind='access'`, [row.grant_id])
    return this.issueTokens(row.client_id, row.operator_id, row.grant_id)
  }

  /** The operator a live access token belongs to, or undefined. */
  async operatorForAccessToken(token: string): Promise<string | undefined> {
    const rows = await this.db.query<{ operator_id: string }>(
      `SELECT operator_id FROM oauth_tokens WHERE token_hash=$1 AND kind='access' AND expires_at > $2`,
      [hashSecret(token), new Date(this.now())],
    )
    return rows[0]?.operator_id
  }

  async revokeGrant(grantId: string): Promise<void> {
    await this.db.query('DELETE FROM oauth_tokens WHERE grant_id=$1', [grantId])
  }

  /** Revokes a token (either kind) and everything else issued in its grant. */
  async revokeToken(token: string): Promise<void> {
    const rows = await this.db.query<{ grant_id: string }>('SELECT grant_id FROM oauth_tokens WHERE token_hash=$1', [
      hashSecret(token),
    ])
    if (rows[0]) await this.revokeGrant(rows[0].grant_id)
  }
}

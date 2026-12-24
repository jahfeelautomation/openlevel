import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import type { MetaApp } from './meta-config'
import { GRAPH_VERSION } from './meta-graph'
import { publicOrigin } from './public-origin'

/** What reading messages needs. The sign-in is refused if any is left out. */
export const REQUIRED_PERMISSIONS = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_messaging',
  'instagram_basic',
  'instagram_manage_messages',
]
/** Asked for as well: without it Facebook can leave out a Page that belongs to a business portfolio. */
const SCOPE = [...REQUIRED_PERMISSIONS, 'business_management'].join(',')
const STATE_MS = 10 * 60_000

export const connectOrigin = (c: Context) => process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, '') || publicOrigin(c)
/** Must be the same in the sign-in address and the code exchange, and listed in the Meta app. */
export const redirectUri = (c: Context) => `${connectOrigin(c)}/api/public/meta/callback`

export interface ConnectState {
  operatorId: string
  locationId: string
}

const sign = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(`meta-connect:${payload}`).digest('base64url')

export function loginUrl(app: MetaApp, redirect: string, state: ConnectState, secret: string): string {
  const data = { ...state, exp: Date.now() + STATE_MS, nonce: randomBytes(12).toString('hex') }
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url')
  const params = new URLSearchParams({
    client_id: app.appId,
    redirect_uri: redirect,
    response_type: 'code',
    state: `${payload}.${sign(payload, secret)}`,
    ...(app.loginConfigId ? { config_id: app.loginConfigId } : { scope: SCOPE }),
  })
  return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params}`
}

/** Null when it was changed, is not ours, or is older than ten minutes. */
export function readState(state: string | undefined, secret: string): ConnectState | null {
  const [payload = '', mac = ''] = (state ?? '').split('.')
  const given = Buffer.from(mac)
  const expected = Buffer.from(sign(payload, secret))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ConnectState & { exp: number }
  return Date.now() < data.exp ? { operatorId: data.operatorId, locationId: data.locationId } : null
}

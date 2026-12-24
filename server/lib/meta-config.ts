import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { resolveSecret } from './vault'

/**
 * The one Meta app OpenLevel uses, read by name from server settings (workflows/social-inbox/CONTEXT.md).
 * Nothing here is saved in the database or sent to a browser, except the app id, which Facebook's sign-in needs.
 */
const setting = (name: string) => resolveSecret(`openlevel:meta:${name}`)?.trim() || undefined

export const metaAppSecret = () => setting('app_secret')
export const metaVerifyToken = () => setting('verify_token')

function tokenKey(): Buffer | undefined {
  const key = Buffer.from(setting('token_key') ?? '', 'base64')
  return key.length === 32 ? key : undefined
}

export interface MetaApp {
  appId: string
  appSecret: string
  /** Facebook Login for Business: the saved permission set to use instead of a scope list. */
  loginConfigId?: string
}

/** Undefined until every server setting is there, so nothing half-works. */
export function metaApp(): MetaApp | undefined {
  const appId = setting('app_id')
  const appSecret = metaAppSecret()
  if (!appId || !appSecret || !metaVerifyToken() || !tokenKey()) return undefined
  return { appId, appSecret, loginConfigId: setting('login_config_id') }
}

/** AES-256-GCM, tied to the location: a value copied to another location's row does not open. */
export function seal(plain: string, locationId: string): string {
  const key = tokenKey()
  if (!key) throw new Error('the Meta token key is not set')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(locationId))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`
}

/** Null when it was sealed with another key, for another location, or changed. */
export function unseal(sealed: string, locationId: string): string | null {
  const key = tokenKey()
  if (!key || !sealed.startsWith('v1.')) return null
  try {
    const raw = Buffer.from(sealed.slice(3), 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(locationId))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

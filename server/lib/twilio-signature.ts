import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'

/** Constant-time compare of two strings, whatever their lengths. */
function digestsMatch(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

/**
 * Twilio signs base64(HMAC-SHA1(url + sorted(key+value)...)) with the account's auth token, over the exact URL it
 * was told to call. Signing over the URL means a delivery replayed at a different endpoint fails. Shared by the
 * call-status, inbound-text and text-status webhooks so they cannot drift.
 */
export function verifyTwilioSignature(input: {
  authToken: string
  url: string
  rawBody: string
  signature: string | undefined
}): boolean {
  if (!input.signature) return false
  const entries = [...new URLSearchParams(input.rawBody).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const signed = input.url + entries.map(([k, v]) => k + v).join('')
  const expected = createHmac('sha1', input.authToken).update(signed).digest('base64')
  return digestsMatch(input.signature, expected)
}

/**
 * The URL Twilio actually signed over. It signs the PUBLIC https URL it was given, but behind Traefik the node
 * server sees http://, so the scheme is restored from X-Forwarded-Proto before verification.
 */
export function deliveredUrl(c: Context): string {
  const url = new URL(c.req.url)
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (proto === 'http' || proto === 'https') url.protocol = `${proto}:`
  return url.toString()
}

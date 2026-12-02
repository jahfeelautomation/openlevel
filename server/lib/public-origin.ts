import type { Context } from 'hono'

/** The public origin as the outside world sees it. Behind Traefik the node server sees http://, so the scheme
 *  comes back from X-Forwarded-Proto. Twilio signs its status callbacks over this exact URL, and campaign
 *  emails link to their unsubscribe page with it. */
export function publicOrigin(c: Context): string {
  const url = new URL(c.req.url)
  const proto = c.req.header('x-forwarded-proto')
  if (proto) url.protocol = `${proto}:`
  return url.origin
}

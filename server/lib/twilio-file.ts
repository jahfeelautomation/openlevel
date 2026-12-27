import type { Database } from '../db/database'
import { resolveTwilioAccount } from './sending/twilio-account'

/** Files a browser or phone may show in place. Anything else is handed over as a plain download. */
const SHOWN = /^(image\/(jpeg|png|gif|webp|heic|heif)|audio\/[a-z0-9.+-]+|video\/(mp4|quicktime|3gpp|webm))$/

const answer = (status: number, error: string) => Response.json({ error }, { status })
export const noFile = () => answer(404, 'File not found.')

function isTwilio(address: string): boolean {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  return url.protocol === 'https:' && url.hostname.endsWith('.twilio.com') && !url.username && !url.port
}

/**
 * A texted picture or a call recording kept at Twilio, fetched with the location's own Twilio keys and passed on
 * to the signed-in person. The keys go to Twilio's own https address only, and never to the person.
 */
export async function twilioFile(
  db: Database,
  locationId: string,
  address: string | null | undefined,
  fetchFile: typeof fetch = fetch,
): Promise<Response> {
  if (!address || !isTwilio(address)) return noFile()
  const account = await resolveTwilioAccount(db, locationId)
  if (!account.ok) return answer(409, 'Twilio is not set up for this business.')
  const file = await fetchFile(address, {
    headers: { authorization: `Basic ${btoa(`${account.accountSid}:${account.authToken}`)}` },
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null)
  if (!file?.ok) return answer(502, 'Twilio could not give us this file. It may have been deleted there.')

  const type = (file.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const shown = SHOWN.test(type)
  return new Response(file.body, {
    headers: {
      'content-type': shown ? type : 'application/octet-stream',
      'content-disposition': shown ? 'inline' : 'attachment',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  })
}

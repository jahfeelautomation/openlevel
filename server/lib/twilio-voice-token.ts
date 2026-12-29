import { createHmac } from 'node:crypto'

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url')

/**
 * A Twilio Voice access token (a signed JWT) for one browser or phone app user (workflows/dialer/CONTEXT.md). It is
 * signed with the location's own API key secret, names one identity, may place calls only through the location's own
 * TwiML app, and expires. No dependency: HS256 over the documented claims.
 */
export function voiceAccessToken(input: {
  accountSid: string
  apiKeySid: string
  apiKeySecret: string
  twimlAppSid: string
  identity: string
  /** Set only for a phone app that may be rung: Twilio's id for the way it wakes that kind of phone. */
  pushCredentialSid?: string | null
  ttlSeconds?: number
  now?: Date
}): { token: string; expiresAt: Date } {
  const iat = Math.floor((input.now ?? new Date()).getTime() / 1000)
  const ttl = Math.min(input.ttlSeconds ?? 3600, 3600)
  const header = { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' }
  const payload = {
    jti: `${input.apiKeySid}-${iat}`,
    iss: input.apiKeySid,
    sub: input.accountSid,
    iat,
    exp: iat + ttl,
    grants: {
      identity: input.identity,
      voice: {
        outgoing: { application_sid: input.twimlAppSid },
        ...(input.pushCredentialSid && { incoming: { allow: true }, push_credential_sid: input.pushCredentialSid }),
      },
    },
  }
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const sig = createHmac('sha256', input.apiKeySecret).update(unsigned).digest('base64url')
  return { token: `${unsigned}.${sig}`, expiresAt: new Date((iat + ttl) * 1000) }
}

/** Instagram and Messenger conversations are read only in OpenLevel (workflows/social-inbox/CONTEXT.md). */
interface SocialFields {
  provider?: string | null
  channel?: string | null
  contact_name?: string | null
  handle?: string | null
  /** An Instagram thread copied from Beeper, which the web app can reply to (workflows/ig-reply-relay). */
  relay_reply?: boolean
}

export const isSocial = (c: SocialFields | null | undefined): boolean => c?.provider === 'meta'

export function channelLabel(c: SocialFields): string {
  if (isSocial(c)) return c.channel === 'messenger' ? 'Messenger' : c.channel === 'sms' ? 'Google Voice text' : 'Instagram'
  return c.channel === 'sms' ? 'Text message' : 'Message'
}

/** Null for every other kind of conversation. */
export function socialName(c: SocialFields | null | undefined): string | null {
  if (!c || !isSocial(c)) return null
  return c.contact_name || (c.handle ? `@${c.handle}` : `Someone on ${channelLabel(c)}`)
}

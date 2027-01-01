import type { Conversation, SocialInboxStatus } from '../../lib/api'

/** How an Instagram or Messenger conversation reads in the inbox (workflows/social-inbox/CONTEXT.md). */
export const isSocial = (conv: Conversation): boolean => conv.provider === 'meta'

export const socialChannel = (conv: Conversation): string =>
  conv.channel === 'messenger' ? 'Messenger' : conv.channel === 'sms' ? 'Google Voice text' : 'Instagram'

/** A Google Voice text thread copied from Beeper: history only. */
export const isTextCopy = (conv: Conversation): boolean => conv.provider === 'meta' && conv.channel === 'sms'

export const socialName = (conv: Conversation): string =>
  conv.contact_name || (conv.handle ? `@${conv.handle}` : `Someone on ${socialChannel(conv)}`)

/** Meta allows a reply for 24 hours after the customer's last message. */
export function replyWindow(endsAt: string | null | undefined, now: Date): { open: boolean; text: string } | null {
  if (!endsAt) return null
  const left = new Date(endsAt).getTime() - now.getTime()
  if (left <= 0) return { open: false, text: '24-hour reply window closed' }
  const minutes = Math.floor(left / 60_000)
  if (minutes < 1) return { open: true, text: 'Less than a minute left to reply' }
  const hours = Math.floor(minutes / 60)
  return { open: true, text: `${hours ? `${hours}h ` : ''}${minutes % 60}m left to reply` }
}

const PROBLEMS = {
  signin: 'The Facebook sign-in has expired or was removed. Connect Facebook again.',
  permission: 'Facebook says OpenLevel is not allowed to read these messages. Connect Facebook again and allow everything it asks for.',
  not_signed_up: 'Facebook is no longer sending messages to OpenLevel. Connect Facebook again.',
  token: 'The saved Facebook sign-in cannot be opened. Connect Facebook again.',
}

/** What is wrong and what to do, or null when it is off or working. */
export function inboxWarning(status: SocialInboxStatus | null): string | null {
  if (!status?.on) return null
  if (!status.connection) return 'Instagram and Messenger are switched on but not connected. New messages are not coming in.'
  if (!status.configured) return 'Instagram and Messenger are switched on, but the server settings are missing. New messages may be missing.'
  const { problem } = status.connection
  return problem ? `Instagram and Messenger need attention. New messages may be missing. ${PROBLEMS[problem]}` : null
}

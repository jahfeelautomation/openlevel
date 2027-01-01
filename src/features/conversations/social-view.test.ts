import { describe, expect, test } from 'vitest'
import type { Conversation, SocialInboxStatus } from '../../lib/api'
import { inboxWarning, isSocial, isTextCopy, replyWindow, socialChannel, socialName } from './social-view'

const NOW = new Date('2026-12-23T12:00:00Z')
const conv = (over: Partial<Conversation> = {}) =>
  ({ id: 'v', contact_id: null, channel: 'instagram', provider: 'meta', status: 'open', ...over }) as Conversation
const status = (over: Partial<SocialInboxStatus> = {}): SocialInboxStatus => ({
  on: true,
  configured: true,
  choices: [],
  connection: { page_name: 'P', ig_username: 'i', state: 'ok', problem: null, checked_at: null, last_event_at: null },
  ...over,
})

describe('Instagram and Messenger in the inbox', () => {
  test('knows which conversations came from Meta', () => {
    expect([conv(), conv({ channel: 'messenger' }), conv({ channel: 'sms', provider: 'twilio' })].map(isSocial)).toEqual([true, true, false])
  })

  test('a Google Voice text copy is labelled as a text and is read only', () => {
    const gv = conv({ channel: 'sms' })
    expect(socialChannel(gv)).toBe('Google Voice text')
    expect(isTextCopy(gv)).toBe(true)
    expect(isTextCopy(conv())).toBe(false)
    expect(isTextCopy(conv({ channel: 'sms', provider: 'twilio' }))).toBe(false)
  })

  test('says how long is left to reply', () => {
    const at = (iso: string | null) => replyWindow(iso, NOW)
    expect(at('2026-12-24T11:30:00Z')).toEqual({ open: true, text: '23h 30m left to reply' })
    expect(at('2026-12-23T12:45:00Z')).toEqual({ open: true, text: '45m left to reply' })
    expect(at('2026-12-23T12:00:20Z')).toEqual({ open: true, text: 'Less than a minute left to reply' })
    expect(at('2026-12-23T12:00:00Z')).toEqual({ open: false, text: '24-hour reply window closed' })
    expect(at(null)).toBeNull()
  })

  test('names the person by contact, then handle, and never leaves a social chat nameless', () => {
    expect(socialName(conv({ contact_name: 'Pat', handle: 'pat.example' }))).toBe('Pat')
    expect(socialName(conv({ handle: 'pat.example' }))).toBe('@pat.example')
    expect(socialName(conv())).toBe('Someone on Instagram')
    expect(socialName(conv({ channel: 'messenger' }))).toBe('Someone on Messenger')
  })

  test('warns only when it is switched on and not working', () => {
    expect(inboxWarning(null)).toBeNull()
    expect(inboxWarning(status())).toBeNull()
    expect(inboxWarning(status({ on: false, connection: null }))).toBeNull()
    expect(inboxWarning(status({ connection: null }))).toContain('not connected')
    expect(inboxWarning(status({ configured: false }))).toContain('server settings')
    for (const problem of ['signin', 'not_signed_up', 'permission', 'token'] as const) {
      const broken = status({ connection: { ...status().connection!, state: 'broken', problem } })
      expect(inboxWarning(broken)).toContain('New messages may be missing')
    }
  })
})

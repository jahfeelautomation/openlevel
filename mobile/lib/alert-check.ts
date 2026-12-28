export interface PhoneState {
  realPhone: boolean
  online: boolean
  allowed: boolean
  sound: boolean
  /** Names of the kinds of alert silenced in the phone's own settings. */
  mutedKinds: string[]
  registered: boolean
}

export interface CheckLine {
  label: string
  ok: boolean
  fix?: string
  /** The fix is in the phone's settings, so offer a button to open them. */
  settings?: boolean
}

/** Why alerts may not be reaching this phone, in the order to fix them. */
export function checkAlerts(state: PhoneState): CheckLine[] {
  const { realPhone, online, allowed, sound, mutedKinds, registered } = state
  return [
    { label: 'Connected to OpenLevel', ok: online, fix: 'Check your signal or Wi-Fi, then check again.' },
    {
      label: 'Alerts are allowed',
      ok: allowed,
      fix: 'Turn on notifications for OpenLevel in your phone settings.',
      settings: true,
    },
    // Each of these cannot pass while an earlier line fails, so only the real cause shows.
    {
      label: 'Sound is on',
      ok: sound || !allowed,
      fix: 'Turn on Sounds for OpenLevel in your phone settings.',
      settings: true,
    },
    {
      label: 'No kind of alert is silenced',
      ok: !mutedKinds.length || !allowed,
      fix: `Silenced on this phone: ${mutedKinds.join(', ')}. Turn them on in your phone settings.`,
      settings: true,
    },
    {
      label: 'This phone is signed up for alerts',
      ok: registered || !online || !allowed,
      fix: realPhone ? 'Tap Check again. If it still fails, sign out and back in.' : 'Alerts only work on a real phone.',
    },
  ]
}

export function sentText({ sent, problem }: { phones: number; sent: number; problem: string | null }): string {
  if (sent > 0 && !problem) return 'Sent. It should show up in a few seconds.'
  if (problem === 'not_registered') return 'This phone is not signed up for alerts yet. Tap Check again.'
  if (problem === 'not_set_up') return 'The OpenLevel server is not set up to send alerts.'
  if (problem === 'unreachable') return 'The alert service did not answer. Try again in a minute.'
  if (problem === 'DeviceNotRegistered') return 'This phone was signed up and then dropped. Sign out and back in.'
  return `The alert was not sent. Reason: ${problem ?? 'unknown'}.`
}

/** Google delivers alerts to a pretend Android phone too; Apple's simulator gets none. */
export const canGetAlerts = (os: string, realPhone: boolean) => os === 'android' || (os === 'ios' && realPhone)

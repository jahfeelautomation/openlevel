/** When the app asks for Face ID, a fingerprint or the phone's code. Pure, so it is tested without a phone. */
const AWAY_MS = 60_000

/** `leftAt` is when the app was last put away, or null when it has just been opened. */
export function needsUnlock({ on, leftAt, now }: { on: boolean; leftAt: number | null; now: number }): boolean {
  if (!on) return false
  if (leftAt === null || now < leftAt) return true
  return now - leftAt >= AWAY_MS
}

// `level` is how the phone itself is locked: 0 means not at all, 1 a PIN or pattern, higher a face or fingerprint.
export function noLockReason(level: number): string | null {
  return level > 0 ? null : 'Set up a screen lock in your phone settings first.'
}

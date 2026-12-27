const SLIDE_AWAY_MS = 500

/** iPhones can freeze when a sheet opens while another is still closing, so the next one waits its turn. */
export const waitToOpen = (os: string, closedAt: number, now: number) =>
  os === 'ios' ? Math.max(0, closedAt + SLIDE_AWAY_MS - now) : 0

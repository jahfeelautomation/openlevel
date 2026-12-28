const SLIDE_AWAY_MS = 500

/** iPhones can freeze when a sheet opens while another is still closing, so the next one waits its turn. */
export const waitToOpen = (os: string, closedAt: number, now: number) =>
  os === 'ios' ? Math.max(0, closedAt + SLIDE_AWAY_MS - now) : 0

type OpenSheet<T> = { id: string; content: T }

/** The sheets open right now, oldest first, so the newest is drawn on top. */
export class SheetStack<T> {
  private sheets: OpenSheet<T>[] = []
  private watchers = new Set<() => void>()
  private putKeyboardAway: () => void

  constructor(putKeyboardAway: () => void = () => {}) {
    this.putKeyboardAway = putKeyboardAway
  }

  open = () => this.sheets

  watch = (tell: () => void) => {
    this.watchers.add(tell)
    return () => { this.watchers.delete(tell) }
  }

  show(id: string, content: T) {
    const now = this.sheets.find((sheet) => sheet.id === id)
    if (!now) {
      this.putKeyboardAway()
      return this.change([...this.sheets, { id, content }])
    }
    if (now.content === content) return
    this.change(this.sheets.map((sheet) => (sheet === now ? { id, content } : sheet)))
  }

  hide(id: string) {
    const left = this.sheets.filter((sheet) => sheet.id !== id)
    if (left.length === this.sheets.length) return
    this.putKeyboardAway()
    this.change(left)
  }

  private change(sheets: OpenSheet<T>[]) {
    this.sheets = sheets
    this.watchers.forEach((tell) => tell())
  }
}

/** How to close each sheet that is open right now, on either phone. */
export class OpenSheets {
  private closers: (() => void)[] = []

  /** Returns what to call once the sheet has closed. */
  opened(close: () => void) {
    const closer = () => close()
    this.closers.push(closer)
    return () => { this.closers = this.closers.filter((other) => other !== closer) }
  }

  /** For going to another screen, which an open sheet would otherwise cover. */
  closeAll() {
    for (const close of [...this.closers].reverse()) close()
  }
}

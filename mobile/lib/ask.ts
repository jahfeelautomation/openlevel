// Pop-ups that respect the app lock. A pop-up is drawn by the phone, above the app, so the
// lock screen alone cannot stop someone from using one that was already open.
export interface PopUpButton {
  text?: string
  style?: 'default' | 'cancel' | 'destructive'
  onPress?: () => void
}

export interface PopUp {
  title: string
  message?: string
  buttons?: PopUpButton[]
}

export class PopUps {
  private locked = false
  private waiting: PopUp[] = []

  constructor(private readonly show: (popUp: PopUp) => void) {}

  /** Shows a pop-up now, or once the app is unlocked. */
  open(popUp: PopUp) {
    if (this.locked) this.waiting.push(popUp)
    else this.show(this.guarded(popUp))
  }

  setLocked(locked: boolean) {
    this.locked = locked
    if (locked) return
    const waiting = this.waiting
    this.waiting = []
    for (const popUp of waiting) this.open(popUp)
  }

  /** Someone signed out: the next person must not see what was waiting. */
  forget() {
    this.waiting = []
  }

  /** A button on a pop-up left open does nothing while the app is locked. */
  private guarded(popUp: PopUp): PopUp {
    if (!popUp.buttons) return popUp
    return {
      ...popUp,
      buttons: popUp.buttons.map((button) => {
        const { onPress } = button
        if (!onPress) return button
        return {
          ...button,
          onPress: () => {
            if (!this.locked) onPress()
          },
        }
      }),
    }
  }
}

/** Which businesses can ring this phone. The choice is the person's and is kept on the server; this signs the phone up for it. */
export interface RingingDeps {
  isOn(locationId: string): Promise<boolean>
  setOn(locationId: string, on: boolean): Promise<unknown>
  token(locationId: string): Promise<{ token: string; canRing: boolean }>
  register(token: string): Promise<void>
  unregister(token: string): Promise<void>
}

export function createRinging(deps: RingingDeps) {
  const here = new Set<string>()

  async function signUp(locationId: string) {
    const { token, canRing } = await deps.token(locationId)
    if (!canRing) return false
    await deps.register(token)
    here.add(locationId)
    return true
  }
  async function takeOff(locationId: string) {
    here.delete(locationId)
    // A pass lasts an hour, so the one from signing up may be too old.
    await deps.unregister((await deps.token(locationId)).token)
  }

  return {
    /** As the app opens: Twilio wants to hear from the phone again now and then. */
    async start(locationIds: string[]) {
      for (const id of locationIds) {
        try {
          if (await deps.isOn(id)) await signUp(id)
        } catch {
          // Calling is off there, or no signal. The next start tries again.
        }
      }
    },
    /** Answers whether calls can ring here now. */
    async turn(locationId: string, on: boolean) {
      if (on) {
        await deps.setOn(locationId, true)
        return signUp(locationId)
      }
      // The server stops ringing this person as soon as the choice is saved, so the rest may fail.
      await deps.setOn(locationId, false)
      await takeOff(locationId).catch(() => {})
      return false
    },
    /** Signing out: the next person on this phone must not get these calls. */
    async stop() {
      for (const id of [...here]) await takeOff(id).catch(() => {})
    },
  }
}

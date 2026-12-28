export interface Place { lat: number; lng: number }
interface Reading { coords: { latitude: number; longitude: number } }

/** What `look` finds, or nothing when it fails or takes longer than `waitMs`. */
async function within(look: () => Promise<Reading | null>, waitMs: number): Promise<Reading | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const tooLong = new Promise<null>((done) => { timer = setTimeout(() => done(null), waitMs) })
    return await Promise.race([look(), tooLong])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Where the phone is, or nothing. `read` takes a new reading. When that is slow or fails, `recent` gives where
 * the phone was a moment ago; the caller keeps that to a few minutes, so an old place is never saved as this one.
 * A check-in must never fail or hang because of location, so a no or an error gives an empty answer. */
export async function placeNow(
  ask: () => Promise<{ granted: boolean }>,
  read: () => Promise<Reading>,
  recent: () => Promise<Reading | null>,
  waitMs = 8_000,
): Promise<Place | Record<string, never>> {
  try {
    if (!(await ask()).granted) return {}
  } catch {
    return {}
  }
  const found = (await within(read, waitMs)) ?? (await within(recent, Math.min(waitMs, 1_000)))
  return found ? { lat: found.coords.latitude, lng: found.coords.longitude } : {}
}

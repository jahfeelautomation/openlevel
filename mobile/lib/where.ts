export interface Place { lat: number; lng: number }

interface Reading { coords: { latitude: number; longitude: number } }

/**
 * Where the phone is right now, or nothing. A check-in must never fail or hang because of location,
 * so a no, an error or a slow reading all give an empty answer.
 */
export async function placeNow(
  ask: () => Promise<{ granted: boolean }>,
  read: () => Promise<Reading>,
  waitMs = 8_000,
): Promise<Place | Record<string, never>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (!(await ask()).granted) return {}
    const tooLong = new Promise<null>((done) => { timer = setTimeout(() => done(null), waitMs) })
    const found = await Promise.race([read(), tooLong])
    return found ? { lat: found.coords.latitude, lng: found.coords.longitude } : {}
  } catch {
    return {}
  } finally {
    clearTimeout(timer)
  }
}

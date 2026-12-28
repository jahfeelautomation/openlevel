/** How far a sideways row must slide so the chosen pill shows whole, or null when it should stay put. */
export function slideTo(
  pill: { x: number; width: number } | undefined,
  shown: { from: number; width: number },
): number | null {
  if (!pill || !shown.width) return null
  if (pill.x >= shown.from && pill.x + pill.width <= shown.from + shown.width) return null
  return Math.max(0, pill.x - (shown.width - pill.width) / 2)
}

/** How to shrink a picture so neither side is over `most`, or null when it already fits. The other side follows. */
export function fitWithin(most: number, width: number, height: number): { width: number } | { height: number } | null {
  if (Math.max(width, height) <= most) return null
  return width >= height ? { width: most } : { height: most }
}

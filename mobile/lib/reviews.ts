/** Who left a review, and where, in words. */
export function reviewer({ author, source }: { author: string | null; source: string }): string {
  const who = author?.trim() || 'Someone'
  if (source === 'direct') return `${who}, on your review page`
  return `${who} on ${source.charAt(0).toUpperCase()}${source.slice(1)}`
}

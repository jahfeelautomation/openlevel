/** How long an open deal has gone without contact, or null when it is not quiet. The server decides which deals are
 *  quiet and since when (workflows/quiet-deals/CONTEXT.md). */
export function quietText(since: string | null | undefined, now: Date): string | null {
  if (!since) return null
  return `No contact for ${Math.floor((now.getTime() - Date.parse(since)) / 86_400_000)} days`
}

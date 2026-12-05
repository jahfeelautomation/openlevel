import type { Opportunity } from '../../lib/api'

/** What a deal card says about a lost deal: "Lost: <reason>", or "Lost" with none. Null when it is not lost. */
export function lostText(opp: Pick<Opportunity, 'status' | 'lost_reason'>): string | null {
  if (opp.status !== 'lost') return null
  const reason = opp.lost_reason?.trim()
  return reason ? `Lost: ${reason}` : 'Lost'
}

/** The conversation thread for one customer number talking to one of the location's numbers. */
export function smsThreadKey(customerPhone: string, ourNumber: string): string {
  return `${customerPhone}|${ourNumber}`
}

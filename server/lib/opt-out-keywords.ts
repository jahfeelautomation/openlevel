/**
 * Which texts change an opt-out (workflows/opt-outs/CONTEXT.md). Only a message that is the keyword
 * alone counts, in any letter case, with spaces and trailing punctuation ignored. "Please stop by
 * Tuesday" is a normal message. The words follow the common carrier keywords.
 */
const OUT = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT'])
const IN = new Set(['START', 'UNSTOP'])

export function optKeyword(body: string | null | undefined): 'out' | 'in' | null {
  const word = (body ?? '').trim().replace(/[\s.!?]+$/, '').replace(/\s+/g, ' ').toUpperCase()
  if (OUT.has(word)) return 'out'
  if (IN.has(word)) return 'in'
  return null
}

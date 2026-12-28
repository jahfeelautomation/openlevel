// Changing many contacts at once. Contract: workflows/contact-bulk/CONTEXT.md

/** The most people the server takes in one go. */
const BULK_MAX = 500

export type BulkChange =
  | { action: 'tag' | 'untag'; tag: string }
  | { action: 'owner'; ownerId: string | null }
  | { action: 'archive' | 'restore' }

export interface BulkCounts {
  changed: number
  unchanged: number
  missing: number
}

/** What happened, plus anyone not reached because something went wrong. */
export interface BulkDone extends BulkCounts {
  left: string[]
  problem?: string
}

const people = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`

/** Picks everyone on screen, or lets go of them when they are all picked already. */
export function toggleShown(picked: ReadonlySet<string>, shown: string[]): Set<string> {
  const next = new Set(picked)
  const all = shown.every((id) => picked.has(id))
  for (const id of shown) all ? next.delete(id) : next.add(id)
  return next
}

/** Sends the change in batches. A problem stops it, and the rest come back in `left` to try again. */
export async function changeMany(ids: string[], send: (some: string[]) => Promise<BulkCounts>): Promise<BulkDone> {
  const done: BulkDone = { changed: 0, unchanged: 0, missing: 0, left: [] }
  for (let at = 0; at < ids.length; at += BULK_MAX) {
    try {
      const did = await send(ids.slice(at, at + BULK_MAX))
      done.changed += did.changed
      done.unchanged += did.unchanged
      done.missing += did.missing
    } catch (e) {
      const problem = e instanceof Error && e.message ? e.message : 'That did not work. Try again.'
      return { ...done, left: ids.slice(at), problem }
    }
  }
  return done
}

/** The question to ask first, or null when the change is quiet and easy to put back. */
export function changeWarning(change: BulkChange, count: number): string | null {
  if (change.action === 'tag') {
    return `Add the tag "${change.tag}" to ${people(count)}? Any automation that starts with this tag will run for each person who gets it.`
  }
  if (change.action === 'archive') return `Archive ${people(count)}? You can bring them back from Archived.`
  return null
}

function whatChanged(change: BulkChange, n: number, owner?: string): string {
  switch (change.action) {
    case 'tag':
      return `Added "${change.tag}" to ${people(n)}.`
    case 'untag':
      return `Took "${change.tag}" off ${people(n)}.`
    case 'archive':
      return `Archived ${people(n)}.`
    case 'restore':
      return `Brought back ${people(n)}.`
    case 'owner':
      if (change.ownerId) return `${owner ?? 'They'} now looks after ${people(n)}.`
      return n === 1 ? 'Nobody looks after this 1 person now.' : `Nobody looks after these ${people(n)} now.`
  }
}

export function resultLine(change: BulkChange, done: BulkDone, owner?: string): string {
  const said = [whatChanged(change, done.changed, owner)]
  if (done.unchanged) said.push(`${people(done.unchanged)} ${done.unchanged === 1 ? 'was' : 'were'} already that way.`)
  if (done.missing) said.push(`${people(done.missing)} ${done.missing === 1 ? 'is' : 'are'} no longer in your contacts.`)
  if (done.left.length) said.push(`Stopped with ${people(done.left.length)} left: ${done.problem}`)
  return said.join(' ')
}

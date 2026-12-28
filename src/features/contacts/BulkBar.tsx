import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { type TeamMember, api } from '../../lib/api'
import { type BulkChange, changeMany, changeWarning, resultLine } from './bulk-contacts'

type Job = 'tag' | 'untag' | 'owner' | 'archive'

const field =
  'h-9 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20'

/** One change for everyone picked in the contact list. Contract: workflows/contact-bulk/CONTEXT.md */
export function BulkBar({
  loc,
  picked,
  tags,
  onDone,
}: {
  loc: string
  picked: ReadonlySet<string>
  tags: string[]
  /** `left` is who still needs the change, when something went wrong part way. */
  onDone: (left: string[]) => void
}) {
  const [job, setJob] = useState<Job>('tag')
  const [tag, setTag] = useState('')
  const [ownerId, setOwnerId] = useState('')
  const [team, setTeam] = useState<TeamMember[]>([])
  const [asking, setAsking] = useState<BulkChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [undo, setUndo] = useState<string[]>([])

  useEffect(() => {
    let active = true
    api
      .team(loc)
      .then((r) => active && setTeam(r.team))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loc])

  // Someone picked or let go: the question on screen no longer has the right number.
  useEffect(() => setAsking(null), [picked])

  async function run(change: BulkChange, ids: string[]) {
    setAsking(null)
    setBusy(true)
    setSaid('')
    setUndo([])
    const done = await changeMany(ids, (some) => api.bulkContacts(loc, some, change))
    const owner = change.action === 'owner' ? team.find((t) => t.id === change.ownerId)?.name : null
    setSaid(resultLine(change, done, owner ?? undefined))
    // Only when every one of them was archived here, so Undo never brings back someone archived earlier.
    if (change.action === 'archive' && !done.unchanged && !done.missing) {
      setUndo(ids.slice(0, ids.length - done.left.length))
    }
    setBusy(false)
    onDone(done.left)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const change: BulkChange =
      job === 'owner'
        ? { action: 'owner', ownerId: ownerId || null }
        : job === 'archive'
          ? { action: 'archive' }
          : { action: job, tag: tag.trim() }
    if (changeWarning(change, picked.size)) setAsking(change)
    else void run(change, [...picked])
  }

  const needsTag = (job === 'tag' || job === 'untag') && !tag.trim()

  return (
    <div data-testid="bulk-bar" className="space-y-2 border-t border-slate-200 bg-surface p-3">
      {said && (
        <p role="status" className="text-xs text-slate-600">
          {said}{' '}
          {undo.length > 0 && (
            <button
              type="button"
              className="font-medium text-brand-700 underline"
              onClick={() => void run({ action: 'restore' }, undo)}
            >
              Undo
            </button>
          )}
        </p>
      )}
      {asking ? (
        <div className="space-y-2">
          <p className="text-sm text-slate-700">{changeWarning(asking, picked.size)}</p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={asking.action === 'archive' ? 'danger' : 'brand'}
              onClick={() => void run(asking, [...picked])}
            >
              {asking.action === 'archive' ? 'Archive' : 'Add tag'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-2">
          <select aria-label="What to do" value={job} onChange={(e) => setJob(e.target.value as Job)} className={field}>
            <option value="tag">Add a tag</option>
            <option value="untag">Remove a tag</option>
            <option value="owner">Change who looks after them</option>
            <option value="archive">Archive</option>
          </select>
          {(job === 'tag' || job === 'untag') && (
            <>
              <Input
                aria-label="Tag"
                placeholder="Tag"
                list="bulk-tags"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
              />
              <datalist id="bulk-tags">
                {tags.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </>
          )}
          {job === 'owner' && (
            <select
              aria-label="Who looks after them"
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
              className={field}
            >
              <option value="">Nobody</option>
              {team.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name ?? 'Unnamed'}
                </option>
              ))}
            </select>
          )}
          <Button type="submit" size="sm" className="w-full" disabled={busy || needsTag || picked.size === 0}>
            {busy ? 'Working…' : `Change ${picked.size.toLocaleString('en-US')} selected`}
          </Button>
        </form>
      )}
    </div>
  )
}

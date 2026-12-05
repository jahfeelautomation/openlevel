import { ListFilter as ListIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { type ContactList, type ContactListFilter, type Pipeline, type TeamMember, api } from '../../lib/api'
import { cn } from '../../lib/utils'

const selectClass =
  'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30'

type Activity = '' | 'active' | 'inactive'

/**
 * Build a saved contact list (workflows/contact-lists/CONTEXT.md): a name and conditions that all
 * have to hold. The count comes from the server, which is what campaigns and automations use, so
 * what you see here is who they would reach right now.
 */
export function ContactListDialog({
  loc,
  tags,
  onCancel,
  onSaved,
}: {
  loc: string
  /** Tags already on contacts, to pick from. */
  tags: string[]
  onCancel: () => void
  onSaved: (list: ContactList) => void
}) {
  const [name, setName] = useState('')
  const [hasMode, setHasMode] = useState<'any' | 'all'>('any')
  const [has, setHas] = useState<string[]>([])
  const [hasNot, setHasNot] = useState<string[]>([])
  const [owner, setOwner] = useState('') // '' anyone, 'none' nobody, else an id
  const [stageId, setStageId] = useState('')
  const [activity, setActivity] = useState<Activity>('')
  const [days, setDays] = useState('30')
  const [team, setTeam] = useState<TeamMember[]>([])
  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  const [preview, setPreview] = useState<{ count: number } | { error: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    api.team(loc).then((r) => active && setTeam(r.team)).catch(() => {})
    api.pipelines(loc).then((r) => active && setPipelines(r.pipelines)).catch(() => {})
    return () => {
      active = false
    }
  }, [loc])

  const dayCount = Number(days)
  const daysOk = Number.isInteger(dayCount) && dayCount >= 1 && dayCount <= 3650

  const filter = useMemo<ContactListFilter | null>(() => {
    const f: ContactListFilter = {}
    const tagsPart: NonNullable<ContactListFilter['tags']> = {}
    if (has.length) tagsPart[hasMode] = has
    if (hasNot.length) tagsPart.none = hasNot
    if (Object.keys(tagsPart).length) f.tags = tagsPart
    if (owner) f.ownerId = owner === 'none' ? null : owner
    if (stageId) f.stageId = stageId
    if (activity) {
      if (!daysOk) return null
      if (activity === 'active') f.activeWithinDays = dayCount
      else f.inactiveForDays = dayCount
    }
    return Object.keys(f).length ? f : null
  }, [has, hasMode, hasNot, owner, stageId, activity, dayCount, daysOk])

  // The live count, from the server. Only the newest answer is shown.
  useEffect(() => {
    if (!filter) {
      setPreview(null)
      return
    }
    let active = true
    const t = setTimeout(() => {
      api
        .previewContactList(loc, filter)
        .then((r) => active && setPreview({ count: r.count }))
        .catch((e) => active && setPreview({ error: e instanceof Error && e.message ? e.message : 'Could not count.' }))
    }, 250)
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [loc, filter])

  const toggle = (set: (fn: (prev: string[]) => string[]) => void, tag: string) =>
    set((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))

  const canSave = Boolean(name.trim() && filter && !saving)

  async function save() {
    if (!canSave || !filter) return
    setSaving(true)
    setError(null)
    try {
      const { list } = await api.createContactList(loc, name.trim(), filter)
      onSaved(list)
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'The list was not saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onCancel}>
      <div
        data-testid="list-dialog"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-lg flex-col rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">New list</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            A list keeps its conditions, not a fixed set of people. Campaigns and automations use whoever
            matches at the time.
          </p>
        </div>

        <div className="ol-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <Label htmlFor="list-name">Name</Label>
            <Input id="list-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Hot buyers" />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-slate-700">Has tags</span>
              <select
                aria-label="Has all or any of the tags"
                value={hasMode}
                onChange={(e) => setHasMode(e.target.value as 'any' | 'all')}
                className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
              >
                <option value="any">any of these</option>
                <option value="all">all of these</option>
              </select>
            </div>
            <TagChips tags={tags} picked={has} onToggle={(t) => toggle(setHas, t)} tone="brand" />
          </div>

          <div>
            <span className="mb-1.5 block text-sm font-medium text-slate-700">Doesn't have tags</span>
            <TagChips tags={tags} picked={hasNot} onToggle={(t) => toggle(setHasNot, t)} tone="red" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="list-owner">Owner</Label>
              <select id="list-owner" value={owner} onChange={(e) => setOwner(e.target.value)} className={selectClass}>
                <option value="">Anyone or nobody</option>
                <option value="none">Nobody owns them</option>
                {team.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name ?? 'Unnamed teammate'}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="list-stage">Open deal in stage</Label>
              <select id="list-stage" value={stageId} onChange={(e) => setStageId(e.target.value)} className={selectClass}>
                <option value="">Any or none</option>
                {pipelines.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {p.stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          <div>
            <Label htmlFor="list-activity">Activity</Label>
            <div className="flex gap-2">
              <select
                id="list-activity"
                value={activity}
                onChange={(e) => setActivity(e.target.value as Activity)}
                className={selectClass}
              >
                <option value="">Any</option>
                <option value="active">Active in the last</option>
                <option value="inactive">No activity in the last</option>
              </select>
              {activity && (
                <div className="flex shrink-0 items-center gap-2">
                  <Input
                    aria-label="Days"
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                    inputMode="numeric"
                    className={cn('w-20', !daysOk && 'border-red-300')}
                  />
                  <span className="text-sm text-slate-500">days</span>
                </div>
              )}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Activity is a message, a form, a payment or anything else on their timeline that wasn't made by an
              automation. A new contact counts as active from when they were added.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3.5">
          <p data-testid="list-count" className="min-w-0 text-xs text-slate-500">
            {error ? (
              <span className="text-red-600">{error}</span>
            ) : !filter ? (
              'Pick at least one condition.'
            ) : preview === null ? (
              'Counting…'
            ) : 'error' in preview ? (
              <span className="text-red-600">{preview.error}</span>
            ) : (
              <>
                <ListIcon className="mr-1 inline h-3.5 w-3.5 text-slate-400" />
                {preview.count} {preview.count === 1 ? 'contact matches' : 'contacts match'} right now
              </>
            )}
          </p>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={!canSave} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save list'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function TagChips({
  tags,
  picked,
  onToggle,
  tone,
}: {
  tags: string[]
  picked: string[]
  onToggle: (tag: string) => void
  tone: 'brand' | 'red'
}) {
  if (tags.length === 0) return <p className="text-xs text-slate-400">No contacts have tags yet.</p>
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map((t) => {
        const on = picked.includes(t)
        return (
          <button
            key={t}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(t)}
            className={cn(
              'rounded-full border px-2.5 py-1 text-xs transition-colors',
              on
                ? tone === 'brand'
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-red-300 bg-red-50 text-red-700'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300',
            )}
          >
            {t}
          </button>
        )
      })}
    </div>
  )
}

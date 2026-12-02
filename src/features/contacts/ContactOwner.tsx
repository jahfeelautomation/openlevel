import { UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type TeamMember } from '../../lib/api'

const NO_NAME = 'Team member with no name'
const GONE = 'Someone no longer on this team'

/**
 * The contact-record "Owner" control: the one person on this location's team who
 * looks after the contact. A person picks it here; no AI sets it. The server only
 * accepts someone with access to this location, so the list below is a convenience,
 * not the guard. Contract: workflows/contact-owner/CONTEXT.md
 */
export function ContactOwner({
  locationId,
  contactId,
  initialOwnerId,
}: {
  locationId: string
  contactId: string
  initialOwnerId: string | null | undefined
}) {
  const [team, setTeam] = useState<TeamMember[] | null>(null)
  const [teamError, setTeamError] = useState(false)
  const [value, setValue] = useState<string>(initialOwnerId ?? '')
  const [savedValue, setSavedValue] = useState<string>(initialOwnerId ?? '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setTeam(null)
    setTeamError(false)
    api
      .team(locationId)
      .then((r) => live && setTeam(r.team))
      .catch(() => live && setTeamError(true))
    return () => {
      live = false
    }
  }, [locationId])

  // Re-sync when the parent switches to a different contact, so the previous
  // contact's owner never lingers.
  useEffect(() => {
    setValue(initialOwnerId ?? '')
    setSavedValue(initialOwnerId ?? '')
    setSaved(false)
    setError(null)
  }, [contactId, initialOwnerId])

  async function commit(next: string) {
    setValue(next)
    setBusy(true)
    setSaved(false)
    setError(null)
    try {
      const r = await api.setContactOwner(locationId, contactId, next || null)
      const now = r.contact.owner_id ?? ''
      setValue(now)
      setSavedValue(now)
      setSaved(true)
    } catch (e) {
      setValue(savedValue) // show what is really saved, not the refused pick
      setError(e instanceof Error && e.message ? e.message : 'Could not save the owner.')
    } finally {
      setBusy(false)
    }
  }

  const gone = value !== '' && team !== null && !team.some((m) => m.id === value)
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-3">
      <label
        htmlFor={`contact-owner-${contactId}`}
        className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-400"
      >
        <UserRound className="h-4 w-4" />
        Owner
      </label>
      <select
        id={`contact-owner-${contactId}`}
        value={value}
        disabled={busy || team === null}
        onChange={(e) => void commit(e.target.value)}
        className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:opacity-60"
      >
        <option value="">No owner</option>
        {(team ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name || NO_NAME}
          </option>
        ))}
        {gone ? (
          <option value={value} disabled>
            {GONE}
          </option>
        ) : null}
      </select>
      <p className="mt-1.5 text-xs text-slate-400">The person on your team who looks after this contact.</p>
      {teamError ? <p className="mt-1 text-xs font-medium text-rose-600">Could not load the team.</p> : null}
      {saved ? <p className="mt-1 text-xs font-medium text-emerald-600">Saved.</p> : null}
      {error ? (
        <p role="alert" className="mt-1 text-xs font-medium text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  )
}

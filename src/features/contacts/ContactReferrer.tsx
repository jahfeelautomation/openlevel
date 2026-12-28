import { Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Avatar } from '../../components/ui/avatar'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { type Contact, type Referrals, api } from '../../lib/api'
import { contactLine, contactTitle, mergeChoices } from './merge-contacts'
import { referralName, sentLine } from './referrals'

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Who sent this contact, and who they have sent (workflows/contact-referral/CONTEXT.md). */
export function ContactReferrer({
  locationId,
  contact,
  referrals,
  onChanged,
}: {
  locationId: string
  contact: Contact
  referrals: Referrals
  onChanged: () => void
}) {
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { by, sent } = referrals

  async function save(referrerId: string | null) {
    setBusy(true)
    setError(null)
    try {
      await api.setContactReferrer(locationId, contact.id, referrerId)
      setPicking(false)
      onChanged()
    } catch (e) {
      setError(messageOf(e, 'That was not saved. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-3">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-400">
        <Users className="h-3.5 w-3.5" /> Referred by
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {by ? (
          <Link to={`/contacts/${by.id}`} className="min-w-0 truncate font-medium text-slate-900 hover:underline">
            {referralName(by)}
          </Link>
        ) : (
          <span className="text-slate-500">Nobody chosen</span>
        )}
        <span className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setPicking(true)}>
            {by ? 'Change' : 'Choose'}
          </Button>
          {by && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void save(null)}>
              Clear
            </Button>
          )}
        </span>
      </div>
      {sent.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-2 text-sm">
          <p className="text-slate-500">{sentLine(sent.length)}</p>
          <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
            {sent.map((person) => (
              <li key={person.id}>
                <Link to={`/contacts/${person.id}`} className="text-slate-800 hover:underline">
                  {referralName(person)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && !picking && (
        <p role="alert" className="mt-2 text-xs text-rose-600">
          {error}
        </p>
      )}
      {picking && (
        <PickReferrer
          locationId={locationId}
          contact={contact}
          busy={busy}
          error={error}
          onCancel={() => {
            setPicking(false)
            setError(null)
          }}
          onPick={(person) => void save(person.id)}
        />
      )}
    </div>
  )
}

function PickReferrer({
  locationId,
  contact,
  busy,
  error,
  onCancel,
  onPick,
}: {
  locationId: string
  contact: Contact
  busy: boolean
  error: string | null
  onCancel: () => void
  onPick: (person: Contact) => void
}) {
  const [contacts, setContacts] = useState<Contact[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [q, setQ] = useState('')

  useEffect(() => {
    let active = true
    api
      .contacts(locationId)
      .then((r) => active && setContacts(r.contacts))
      .catch(() => active && setLoadError('Your contacts could not be loaded. Close this and try again.'))
    return () => {
      active = false
    }
  }, [locationId])

  const choices = mergeChoices(contacts ?? [], contact.id, q)
  const problem = error ?? loadError
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={busy ? undefined : onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="referrer-title"
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 id="referrer-title" className="text-base font-semibold text-slate-900">
            Who sent {contactTitle(contact)}?
          </h2>
        </div>
        <div className="space-y-3 px-5 py-4">
          <Input
            autoFocus
            aria-label="Search contacts"
            placeholder="Search by name, phone or email"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {choices.map((person) => (
              <button
                key={person.id}
                type="button"
                disabled={busy}
                onClick={() => onPick(person)}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50 disabled:opacity-50"
              >
                <Avatar name={contactTitle(person)} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-slate-900">{contactTitle(person)}</span>
                  <span className="block truncate text-xs text-slate-500">{contactLine(person)}</span>
                </span>
              </button>
            ))}
            {contacts && choices.length === 0 && <p className="px-2 py-3 text-sm text-slate-500">Nobody found.</p>}
            {!contacts && !loadError && <p className="px-2 py-3 text-sm text-slate-500">Loading contacts...</p>}
          </div>
          {problem && (
            <p role="alert" className="text-sm text-rose-600">
              {problem}
            </p>
          )}
        </div>
        <div className="flex justify-end border-t border-slate-100 px-5 py-3">
          <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
}

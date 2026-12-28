import { useEffect, useState } from 'react'
import { Avatar } from '../../components/ui/avatar'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { type Contact, api } from '../../lib/api'
import { contactLine, contactTitle, mergeChoices } from './merge-contacts'

/** Merge another contact into the one that is open: find them, check, merge. The open contact is always the one kept. */
export function MergeContactDialog({
  locationId,
  contact,
  onCancel,
  onMerged,
}: {
  locationId: string
  contact: Contact
  onCancel: () => void
  onMerged: () => void
}) {
  const [contacts, setContacts] = useState<Contact[] | null>(null)
  const [q, setQ] = useState('')
  const [other, setOther] = useState<Contact | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    api
      .contacts(locationId)
      .then((r) => active && setContacts(r.contacts))
      .catch(() => active && setError('Your contacts could not be loaded. Close this and try again.'))
    return () => {
      active = false
    }
  }, [locationId])

  async function merge() {
    if (!other) return
    setWorking(true)
    setError(null)
    try {
      await api.mergeContacts(locationId, contact.id, other.id)
      onMerged()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'The contacts were not merged. Try again.')
      setWorking(false)
    }
  }

  const choices = mergeChoices(contacts ?? [], contact.id, q)
  const name = contactTitle(contact)
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={working ? undefined : onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-title"
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 id="merge-title" className="text-base font-semibold text-slate-900">
            {other ? `Merge into ${name}?` : `Merge another contact into ${name}`}
          </h2>
        </div>
        <div className="space-y-3 px-5 py-4">
          {other ? (
            <>
              <Person contact={other} />
              <p className="text-sm text-slate-600">
                Their messages, calls, appointments, deals, tasks, notes and payments move to {name}. {name} keeps their
                own name and details, and gains any phone, email or tag they were missing.
              </p>
              <p className="text-sm font-medium text-slate-900">This can't be undone.</p>
            </>
          ) : (
            <>
              <Input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by name, phone or email"
                aria-label="Find the duplicate"
              />
              <div className="ol-scroll max-h-72 overflow-y-auto">
                {contacts === null && !error ? <p className="py-2 text-sm text-slate-500">Loading contacts</p> : null}
                {contacts && choices.length === 0 ? <p className="py-2 text-sm text-slate-500">No contacts found.</p> : null}
                {choices.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setOther(c)}
                    className="block w-full rounded-lg px-2 py-2 text-left hover:bg-slate-50"
                  >
                    <Person contact={c} />
                  </button>
                ))}
              </div>
            </>
          )}
          {error ? (
            <p role="alert" className="text-sm text-rose-700">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={working}
            onClick={other ? () => { setOther(null); setError(null) } : onCancel}
          >
            {other ? 'Back' : 'Cancel'}
          </Button>
          {other ? (
            <Button type="button" variant="danger" size="sm" disabled={working} onClick={() => void merge()}>
              {working ? 'Merging' : 'Merge'}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Person({ contact }: { contact: Contact }) {
  const name = contactTitle(contact)
  return (
    <span className="flex items-center gap-3">
      <Avatar name={name} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-900">{name}</span>
        <span className="block truncate text-xs text-slate-500">{contactLine(contact)}</span>
      </span>
    </span>
  )
}

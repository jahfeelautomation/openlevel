import { type ChangeEvent, type FormEvent, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, type Contact, api } from '../../lib/api'
import { type DetailsForm, detailsFormOf, editOf } from './contact-workspace'

interface Duplicate {
  id: string
  name: string | null
  archived: boolean
}

const wasOf = (c: Contact) => ({ name: c.name, phone: c.phones[0] ?? null, email: c.emails[0] ?? null })

/**
 * A person edits the contact's name, main phone and main email. No AI changes these. The server checks the
 * phone and email, refuses one another contact already has, and refuses to overwrite a change someone else
 * saved first. Contract: workflows/contact-edit/CONTEXT.md
 */
export function EditContactDetails({
  locationId,
  contact,
  onChanged,
  onClose,
}: {
  locationId: string
  contact: Contact
  /** The contact as it is saved now: after a save, or after finding someone else changed it. */
  onChanged: (contact: Contact) => void
  onClose: () => void
}) {
  const [start, setStart] = useState<DetailsForm>(() => detailsFormOf(contact))
  const [form, setForm] = useState<DetailsForm>(start)
  const [was, setWas] = useState(() => wasOf(contact))
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (sending.current) return
    const edit = editOf(start, form)
    if (!edit) return onClose()
    sending.current = true
    setBusy(true)
    setError(null)
    setDuplicate(null)
    try {
      const r = await api.editContact(locationId, contact.id, edit, was)
      onChanged(r.contact)
      onClose()
    } catch (err) {
      const data = err instanceof ApiError ? (err.data as { contact?: Contact; duplicate?: Duplicate } | undefined) : undefined
      if (data?.contact) {
        // Someone else saved first: show what is saved now, so the person decides again.
        const now = detailsFormOf(data.contact)
        setStart(now)
        setForm(now)
        setWas(wasOf(data.contact))
        onChanged(data.contact)
      }
      setDuplicate(data?.duplicate ?? null)
      setError(err instanceof Error && err.message ? err.message : 'Could not save the changes.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const set = (f: keyof DetailsForm) => (e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [f]: e.target.value })
  const phoneChanged = form.phone.trim() !== start.phone.trim()
  const box =
    'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700'

  return (
    <form onSubmit={save} className="mt-4 space-y-3 text-sm" aria-label="Edit contact details" data-testid="edit-details">
      <label className="block">
        <span className="text-slate-600">Name</span>
        <input className={box} value={form.name} onChange={set('name')} autoComplete="off" maxLength={200} />
      </label>
      <label className="block">
        <span className="text-slate-600">Phone</span>
        <input className={box} value={form.phone} onChange={set('phone')} inputMode="tel" autoComplete="off" maxLength={40} />
        {contact.phones.length > 1 ? <span className="mt-1 block text-xs text-slate-500">Other saved numbers stay as they are.</span> : null}
        {phoneChanged ? (
          <span className="mt-1 block text-xs text-slate-600" data-testid="phone-note">
            Calls and campaigns will use the new number. Replies in a conversation that is already open still go to the
            number it started with.
          </span>
        ) : null}
      </label>
      <label className="block">
        <span className="text-slate-600">Email</span>
        <input className={box} value={form.email} onChange={set('email')} inputMode="email" autoComplete="off" maxLength={320} />
      </label>
      {error ? (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-rose-800">
          {error}{' '}
          {duplicate ? (
            <Link to={`/contacts/${duplicate.id}`} className="font-medium underline underline-offset-4">
              Open that contact
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-emerald-900 px-4 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

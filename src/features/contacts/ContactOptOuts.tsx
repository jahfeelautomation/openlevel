import { BellOff } from 'lucide-react'
import { useRef, useState } from 'react'
import { type Contact, type OptOut, api } from '../../lib/api'
import { optOutText } from './contact-workspace'

const CHANNELS = [
  { channel: 'sms', label: 'Texts' },
  { channel: 'email', label: 'Email' },
] as const

/**
 * Whether the contact's main phone and main email can get marketing messages. A person can opt either out,
 * or undo an opt-out a person made. Only the customer can undo their own STOP. No AI changes this.
 * Contract: workflows/opt-outs/CONTEXT.md
 */
export function ContactOptOuts({
  locationId,
  contact,
  optOuts,
  onChanged,
}: {
  locationId: string
  contact: Contact
  optOuts: OptOut[]
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)

  async function change(channel: 'sms' | 'email', optedOut: boolean) {
    if (sending.current) return
    sending.current = true
    setBusy(channel)
    setError(null)
    try {
      if (optedOut) await api.undoContactOptOut(locationId, contact.id, channel)
      else await api.optOutContact(locationId, contact.id, channel)
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not save that.')
    } finally {
      sending.current = false
      setBusy(null)
      onChanged()
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-3" data-testid="opt-outs">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-400">
        <BellOff className="h-4 w-4" />
        Marketing messages
      </p>
      <ul className="space-y-2 text-sm">
        {CHANNELS.map(({ channel, label }) => {
          const s = optOutText(channel, contact, optOuts)
          const has = channel === 'sms' ? contact.phones.length > 0 : contact.emails.length > 0
          return (
            <li key={channel} className="flex items-center justify-between gap-2" data-channel={channel}>
              <span>
                <span className="text-slate-500">{label}: </span>
                <span className={s.optedOut ? 'font-semibold text-rose-800' : 'text-slate-900'}>{s.text}</span>
              </span>
              {has && !s.byCustomer ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => change(channel, s.optedOut)}
                  className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {s.optedOut ? 'Undo opt-out' : 'Opt out'}
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-rose-800">
          {error}
        </p>
      ) : null}
    </div>
  )
}

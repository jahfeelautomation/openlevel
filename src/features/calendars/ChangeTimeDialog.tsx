import { type FormEvent, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import type { Appointment } from '../../lib/api'
import { localParts } from './appointment-meta'

/** Move one appointment to a new date and time. The server refuses a time that
 *  overlaps another appointment on the same calendar, and the window then stays
 *  open with the reason so the person can pick another time. */
export function ChangeTimeDialog({
  appt,
  onCancel,
  onSave,
}: {
  appt: Appointment
  onCancel: () => void
  onSave: (startsAt: string, endsAt: string) => Promise<void>
}) {
  const start = localParts(appt.starts_at)
  const [date, setDate] = useState(start.date)
  const [time, setTime] = useState(start.time)
  const [duration, setDuration] = useState(() =>
    Math.max(5, Math.round((new Date(appt.ends_at).getTime() - new Date(appt.starts_at).getTime()) / 60_000)),
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    const from = new Date(`${date}T${time}`)
    if (!date || !time || duration <= 0 || Number.isNaN(from.getTime())) {
      setError('Pick a date, a start time and a length.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(from.toISOString(), new Date(from.getTime() + duration * 60_000).toISOString())
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't confirm the new time. Check the calendar before you try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={saving ? undefined : onCancel}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Change time</h2>
          <p className="mt-0.5 truncate text-sm text-slate-500">{appt.title}</p>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div className="grid grid-cols-[1fr_1fr_auto] gap-3">
            <div>
              <Label htmlFor="move-date">Date</Label>
              <Input id="move-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="move-time">Time</Label>
              <Input id="move-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </div>
            <div className="w-20">
              <Label htmlFor="move-duration">Mins</Label>
              <Input
                id="move-duration"
                type="number"
                min={5}
                step={5}
                value={duration}
                onChange={(e) => setDuration(Number.parseInt(e.target.value, 10) || 0)}
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? 'Saving…' : 'Save time'}
          </Button>
        </div>
      </form>
    </div>
  )
}

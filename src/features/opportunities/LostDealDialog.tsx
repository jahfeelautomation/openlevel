import { type FormEvent, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'

/**
 * Asks why a deal was lost before marking it lost. The reason is optional and a person writes it; reasons this
 * location has used before are offered as suggestions. Marks lost once, however fast it is clicked.
 * Contract: workflows/deal-lost-reason/CONTEXT.md
 */
export function LostDealDialog({
  dealName,
  pastReasons,
  onCancel,
  onConfirm,
}: {
  dealName: string
  pastReasons: string[]
  onCancel: () => void
  onConfirm: (reason: string | null) => Promise<void> | void
}) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const sending = useRef(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    sending.current = true
    setSaving(true)
    try {
      await onConfirm(reason.trim() || null)
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onCancel}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl"
        aria-label="Mark deal lost"
        data-testid="lost-dialog"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Mark “{dealName}” lost</h2>
        </div>
        <div className="space-y-2 px-5 py-4">
          <Label htmlFor="lost-reason">Why was it lost? (optional)</Label>
          <Input
            id="lost-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            list="lost-reasons"
            autoFocus
            placeholder="For example: went with another buyer"
          />
          <datalist id="lost-reasons">
            {pastReasons.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <p className="text-xs text-slate-500">This shows on the deal and in the list of reasons deals are lost.</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? 'Saving…' : 'Mark lost'}
          </Button>
        </div>
      </form>
    </div>
  )
}

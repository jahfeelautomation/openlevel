import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { Toggle } from '../../components/ui/toggle'
import { useAuth } from '../../state/auth'
import { useTenant } from '../../state/location'

export const selectClass =
  'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:cursor-not-allowed disabled:opacity-50'

/** The chosen business, and whether the person signed in may change its phone settings. */
export function usePhoneOwner() {
  const { current } = useTenant()
  const { operator } = useAuth()
  return { loc: current?.id ?? '', owner: operator?.role === 'owner' }
}

/** Loads one thing and forgets it when the business changes, so one business never shows another's settings. */
export function useLoaded<T>(load: (loc: string) => Promise<T>, loc: string) {
  const [state, setState] = useState<{ loc: string; data?: T; error?: string }>({ loc: '' })
  const reload = useCallback(async () => {
    if (!loc) return
    try {
      const data = await load(loc)
      setState({ loc, data })
    } catch (e) {
      setState({ loc, error: e instanceof Error ? e.message : 'Could not load this page.' })
    }
    // `load` is written inline by each page and only depends on the business.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc])
  useEffect(() => {
    let live = true
    setState({ loc: '' })
    if (!loc) return
    load(loc).then(
      (data) => live && setState({ loc, data }),
      (e) => live && setState({ loc, error: e instanceof Error ? e.message : 'Could not load this page.' }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc])
  const mine = state.loc === loc
  return { data: mine ? state.data : undefined, error: mine ? state.error : undefined, setData: (data: T) => setState({ loc, data }), reload }
}

/** Runs one change at a time and keeps the reason when it fails. */
export function useWork() {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function work(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await action()
      return true
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work. Nothing was changed.')
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, problem, work, clear: () => setProblem(null) }
}

export function SettingsPage({ title, detail, action, children }: { title: string; detail: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
          <p className="text-xs text-slate-500">{detail}</p>
        </div>
        {action}
      </header>
      <div className="ol-scroll min-h-0 flex-1 overflow-y-auto bg-slate-50 px-5 py-5">
        <div className="mx-auto max-w-2xl space-y-4">{children}</div>
      </div>
    </div>
  )
}

export function Panel({ title, detail, children }: { title?: string; detail?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      {title ? <h2 className="text-sm font-semibold text-slate-900">{title}</h2> : null}
      {detail ? <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{detail}</p> : null}
      <div className={title ? 'mt-3' : undefined}>{children}</div>
    </section>
  )
}

export function Problem({ text }: { text?: string | null }) {
  return text ? <p role="alert" className="text-sm font-medium text-rose-600">{text}</p> : null
}

export function OwnerOnly({ owner }: { owner: boolean }) {
  return owner ? null : <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">Only an owner can change this.</p>
}

export function SwitchLine({ title, detail, on, onChange, disabled }: { title: string; detail?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div>
        <p className="text-sm font-medium text-slate-900">{title}</p>
        {detail ? <p className="text-xs text-slate-500">{detail}</p> : null}
      </div>
      <Toggle on={on} onChange={onChange} label={title} disabled={disabled} />
    </div>
  )
}

/** A box over the page. Escape or a click outside closes it, except while something is being saved. */
export function Dialog({ title, busy, onClose, children }: { title: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={busy ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-slate-200 bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="border-b border-slate-100 px-5 py-4 text-base font-semibold text-slate-900">{title}</h2>
        <div className="space-y-4 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex justify-end border-t border-slate-100 px-5 py-3">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  )
}

/** The exact words the server asks for before it spends money or moves a live number. */
export function TypeToConfirm({ words, typed, onType }: { words: string; typed: string; onType: (typed: string) => void }) {
  return (
    <div>
      <Label htmlFor="confirm-words">Type {words} to go ahead</Label>
      <Input id="confirm-words" className="mt-1" value={typed} autoComplete="off" onChange={(e) => onType(e.target.value)} />
    </div>
  )
}

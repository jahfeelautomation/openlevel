import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../../components/ui/button'
import type { ActiveRun } from '../../lib/api'
import { formatDayLabel, formatTime } from '../../lib/utils'
import { inItLine } from './automation-meta'

const when = (iso: string) => `${formatDayLabel(iso)}, ${formatTime(iso)}`

/** One person in an automation, or one automation a person is in, with a way out. Asks once before it stops. */
export function InItRow({ run, title, to, onStop }: { run: ActiveRun; title: string; to?: string; onStop: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'asking' | 'stopping'>('idle')
  const [error, setError] = useState<string | null>(null)

  async function stop() {
    setState('stopping')
    setError(null)
    try {
      await onStop()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not stop it.')
      setState('idle')
    }
  }

  return (
    <li className="py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          {to ? (
            <Link to={to} className="block truncate text-sm font-medium text-slate-800 hover:text-brand-600">{title}</Link>
          ) : (
            <p className="truncate text-sm font-medium text-slate-800">{title}</p>
          )}
          <p className="text-xs text-slate-500">{inItLine(run, when)}</p>
        </div>
        {state === 'idle' ? (
          <Button size="sm" variant="ghost" onClick={() => setState('asking')}>Stop</Button>
        ) : (
          <span className="flex shrink-0 gap-1">
            <Button size="sm" variant="ghost" onClick={() => setState('idle')} disabled={state === 'stopping'}>Keep</Button>
            <Button size="sm" variant="danger" onClick={() => void stop()} disabled={state === 'stopping'}>
              {state === 'stopping' ? 'Stopping…' : 'Stop it'}
            </Button>
          </span>
        )}
      </div>
      {error ? <p role="alert" className="mt-1 text-xs text-rose-600">{error}</p> : null}
    </li>
  )
}

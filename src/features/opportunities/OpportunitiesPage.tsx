import { Plus } from 'lucide-react'
import { type DragEvent, useEffect, useMemo, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import { ApiError, type Contact, type NewOpportunity, type Opportunity, type Pipeline, api } from '../../lib/api'
import { cn, formatMoney } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { LostDealDialog } from './LostDealDialog'
import { NewOpportunityDialog } from './NewOpportunityDialog'
import { OpportunityCard } from './OpportunityCard'

const UNSURE = "We couldn't confirm that change. The board now shows what's saved."
const NEW_UNSURE = "We couldn't confirm the new deal was saved. The board now shows what's saved."
const REFUSED = "That change wasn't saved. The board now shows what's saved."

/** True when the server answered and said no, so nothing was saved. */
const refused = (e: unknown): e is ApiError => e instanceof ApiError && e.status < 500

/** The server's own sentence for a refusal it explains (400), a plain fallback for any other. */
const reasonOf = (e: ApiError) => (e.status === 400 && e.message ? e.message : REFUSED)

export function OpportunitiesPage() {
  const { current } = useTenant()
  const loc = current?.id

  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  const [pipelineId, setPipelineId] = useState<string>('')
  const [opps, setOpps] = useState<Opportunity[]>([])
  const [contactsById, setContactsById] = useState<Record<string, Contact>>({})
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'failed'>('loading')
  const [dealsFailed, setDealsFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [dragOverStage, setDragOverStage] = useState<string | null>(null)
  const [dialogStageId, setDialogStageId] = useState<string | null>(null)
  // The deal being marked lost, while the "why was it lost" question is open (workflows/deal-lost-reason).
  const [losing, setLosing] = useState<Opportunity | null>(null)
  const [lostReasons, setLostReasons] = useState<{ reason: string; count: number }[]>([])

  // Load pipelines + contacts when the sub-account changes, or on Try again.
  // A failed load shows the failure screen, never "No pipelines yet".
  useEffect(() => {
    if (!loc) return
    let active = true
    setStatus('loading')
    Promise.all([api.pipelines(loc), api.contacts(loc)])
      .then(([p, c]) => {
        if (!active) return
        setPipelines(p.pipelines)
        setContactsById(Object.fromEntries(c.contacts.map((x) => [x.id, x])))
        setPipelineId((prev) => prev || p.pipelines[0]?.id || '')
        setStatus(p.pipelines.length > 0 ? 'ready' : 'empty')
      })
      .catch(() => active && setStatus('failed'))
    return () => {
      active = false
    }
  }, [loc, attempt])

  // Load opportunities whenever the selected pipeline changes, or on Try again.
  // A failed load shows the failure screen, never an empty board.
  useEffect(() => {
    if (!loc || !pipelineId) return
    let active = true
    setDealsFailed(false)
    api
      .opportunities(loc, pipelineId)
      .then((r) => active && setOpps(r.opportunities))
      .catch(() => active && setDealsFailed(true))
    return () => {
      active = false
    }
  }, [loc, pipelineId, attempt])

  // This location's lost deals counted by reason. Only used to suggest and to show; a failure just shows none.
  const loadLostReasons = () => {
    if (!loc) return
    api
      .lostReasons(loc)
      .then((r) => setLostReasons(r.reasons))
      .catch(() => setLostReasons([]))
  }
  useEffect(loadLostReasons, [loc, attempt])

  const pipeline = pipelines.find((p) => p.id === pipelineId)
  const stages = pipeline?.stages ?? []

  const reloadOpps = async () => {
    if (!loc || !pipelineId) return
    try {
      const r = await api.opportunities(loc, pipelineId)
      setOpps(r.opportunities)
    } catch {
      setDealsFailed(true)
    }
  }

  /** After a refusal or an unconfirmed change: show what is saved, stages included. Never resends. */
  const showSaved = async () => {
    if (!loc) return
    try {
      const p = await api.pipelines(loc)
      setPipelines(p.pipelines)
      setPipelineId((prev) => (p.pipelines.some((x) => x.id === prev) ? prev : (p.pipelines[0]?.id ?? '')))
    } catch {
      setDealsFailed(true)
      return
    }
    await reloadOpps()
  }

  /** Tell the person what happened to a change, then show what is saved. */
  const afterFailure = (e: unknown) => {
    setNotice(refused(e) ? reasonOf(e) : UNSURE)
    void showSaved()
  }

  const nameFor = (opp: Opportunity) =>
    opp.contact_id ? (contactsById[opp.contact_id]?.name ?? undefined) : undefined

  const openValue = useMemo(
    () => opps.filter((o) => o.status === 'open').reduce((sum, o) => sum + o.value_cents, 0),
    [opps],
  )

  function onDrop(e: DragEvent, stageId: string) {
    e.preventDefault()
    setDragOverStage(null)
    const id = e.dataTransfer.getData('text/plain')
    const opp = opps.find((o) => o.id === id)
    if (!loc || !opp || opp.stage_id === stageId) return
    setNotice(null)
    setOpps((prev) => prev.map((o) => (o.id === id ? { ...o, stage_id: stageId } : o))) // optimistic
    api.moveOpportunity(loc, id, stageId).catch(afterFailure)
  }

  function setWon(id: string) {
    if (!loc) return
    setNotice(null)
    setOpps((prev) => prev.map((o) => (o.id === id ? { ...o, status: 'won' } : o)))
    api.setOpportunityStatus(loc, id, 'won').catch(afterFailure)
  }

  /** Marks the deal lost with the reason the person gave (or none). Closes the question either way. */
  async function markLost(id: string, reason: string | null) {
    if (!loc) return
    setNotice(null)
    try {
      const r = await api.setOpportunityStatus(loc, id, 'lost', reason)
      setOpps((prev) => prev.map((o) => (o.id === id ? r.opportunity : o)))
    } catch (e) {
      afterFailure(e)
    } finally {
      setLosing(null)
      loadLostReasons()
    }
  }

  /**
   * Returns the reason to show in the form when the server refused (the form stays open with what was typed),
   * or null when the form can close. With no answer the deal may have saved, so the form closes rather than
   * invite a second send, and the board shows what is saved.
   */
  async function createOpp(input: Omit<NewOpportunity, 'pipelineId'>): Promise<string | null> {
    if (!loc || !pipelineId) return null
    setNotice(null)
    try {
      await api.createOpportunity(loc, { pipelineId, ...input })
    } catch (e) {
      if (refused(e)) {
        void showSaved()
        return reasonOf(e)
      }
      setDialogStageId(null)
      setNotice(NEW_UNSURE)
      void showSaved()
      return null
    }
    setDialogStageId(null)
    await reloadOpps()
    return null
  }

  const tryAgain = () => {
    setNotice(null)
    setAttempt((a) => a + 1)
  }

  if (!loc) return <Empty message="Select a sub-account to view opportunities." />
  if (status === 'failed' || dealsFailed) return <LoadFailed onRetry={tryAgain} />
  if (status === 'loading') return <PageSpinner />
  if (status === 'empty' || !pipeline) return <Empty message="No pipelines yet." />

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* flex-wrap: on narrow screens the action cluster wraps below the title */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3.5 lg:px-6">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-slate-900">Opportunities</h1>
          <p className="min-w-0 truncate text-xs text-slate-500">
            {opps.length} {opps.length === 1 ? 'opportunity' : 'opportunities'} ·{' '}
            {formatMoney(openValue)} open
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pipelines.length > 1 && (
            <select
              value={pipelineId}
              onChange={(e) => setPipelineId(e.target.value)}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 shadow-sm focus:outline-none"
            >
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <Button size="sm" onClick={() => setDialogStageId(stages[0]?.id ?? '')}>
            <Plus className="h-4 w-4" />
            Add opportunity
          </Button>
        </div>
      </header>

      {notice && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 border-b border-rose-100 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 lg:px-6"
        >
          <p>{notice}</p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 text-xs font-medium underline hover:text-rose-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {lostReasons.length > 0 && (
        <details className="border-b border-slate-200 bg-white px-4 py-2 text-sm lg:px-6" data-testid="lost-reasons">
          <summary className="cursor-pointer font-medium text-slate-600">Why deals were lost</summary>
          <ul className="mt-2 space-y-1 pb-1">
            {lostReasons.map((r) => (
              <li key={r.reason} className="flex justify-between gap-4 text-slate-600">
                <span className="break-words">{r.reason}</span>
                <span className="shrink-0 tabular-nums text-slate-400">{r.count}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* overflow-x-auto + shrink-0 lanes = kanban scrolls horizontally on all viewports */}
      <div className="ol-scroll min-h-0 flex-1 overflow-x-auto bg-slate-50 p-4">
        <div className="flex h-full min-h-[400px] gap-4">
          {stages.map((stage) => {
            const cards = opps.filter((o) => o.stage_id === stage.id)
            const colValue = cards
              .filter((o) => o.status !== 'lost' && o.status !== 'abandoned')
              .reduce((sum, o) => sum + o.value_cents, 0)
            const over = dragOverStage === stage.id
            return (
              <div key={stage.id} className="flex w-72 shrink-0 flex-col">
                <div className="mb-2 flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-700">{stage.name}</span>
                    <span className="rounded-full bg-slate-200 px-1.5 text-[11px] font-medium text-slate-600">
                      {cards.length}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-400">{formatMoney(colValue)}</span>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOverStage(stage.id)
                  }}
                  onDragLeave={() => setDragOverStage((s) => (s === stage.id ? null : s))}
                  onDrop={(e) => onDrop(e, stage.id)}
                  className={cn(
                    'ol-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-xl border-2 border-dashed border-transparent bg-slate-100/70 p-2 transition-colors',
                    over && 'border-brand-300 bg-brand-50',
                  )}
                >
                  {cards.map((opp) => (
                    <OpportunityCard
                      key={opp.id}
                      opp={opp}
                      contactName={nameFor(opp)}
                      onDragStart={() => setDragOverStage(null)}
                      onWon={setWon}
                      onLost={() => setLosing(opp)}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={() => setDialogStageId(stage.id)}
                    className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white hover:text-slate-600"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {losing && (
        <LostDealDialog
          dealName={losing.name}
          pastReasons={lostReasons.map((r) => r.reason)}
          onCancel={() => setLosing(null)}
          onConfirm={(reason) => markLost(losing.id, reason)}
        />
      )}

      {dialogStageId !== null && (
        <NewOpportunityDialog
          stages={stages}
          contacts={Object.values(contactsById)}
          defaultStageId={dialogStageId || (stages[0]?.id ?? '')}
          onCancel={() => setDialogStageId(null)}
          onCreate={createOpp}
        />
      )}
    </div>
  )
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <div role="alert" className="max-w-xs space-y-3">
        <p className="text-sm font-medium text-slate-700">We couldn't load your deals.</p>
        <p className="text-sm text-slate-500">Nothing was changed. Check your connection and try again.</p>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  )
}

function Empty({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <p className="max-w-xs text-sm text-slate-400">{message}</p>
    </div>
  )
}

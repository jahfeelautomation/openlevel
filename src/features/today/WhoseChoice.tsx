import { type ReactNode, useEffect, useState } from 'react'
import { type TeamMember, api } from '../../lib/api'
import { cn } from '../../lib/utils'
import { useAuth } from '../../state/auth'
import { WORDS, type Whose, pick, whoHas, withTeam } from './whose'

const KEY = 'ol.whose'

/** The Just me / My team choice, shared by Today and Needs review and remembered on this device. */
export function useWhose(loc: string | undefined) {
  const me = useAuth().operator?.id ?? null
  const [whose, setWhose] = useState<Whose>(() => (localStorage.getItem(KEY) === 'team' ? 'team' : 'me'))
  // null while loading; empty when it could not load.
  const [team, setTeam] = useState<TeamMember[] | null>(null)

  useEffect(() => {
    if (!loc) return
    let active = true
    setTeam(null)
    api
      .team(loc)
      .then((r) => active && setTeam(r.team))
      .catch(() => active && setTeam([]))
    return () => {
      active = false
    }
  }, [loc])

  const choose = (to: Whose) => {
    localStorage.setItem(KEY, to)
    setWhose(to)
  }
  return {
    whose,
    choose,
    /** Someone who works alone has nothing to choose. */
    alone: team === null || team.length === 1,
    mine: <T extends { in_charge?: string | null }>(rows: T[]) => pick(rows, whose, me),
    more: (rows: { in_charge?: string | null }[]) => withTeam(rows, whose, me),
    who: (inCharge: string | null | undefined) => whoHas(inCharge, team ?? [], me),
  }
}

type Choice = ReturnType<typeof useWhose>

export function WhoseChoice({ choice }: { choice: Choice }) {
  if (choice.alone) return null
  return (
    <div role="group" aria-label="Whose work" className="flex shrink-0 gap-1 rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
      {(['me', 'team'] as const).map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={choice.whose === id}
          onClick={() => choice.choose(id)}
          className={cn('rounded-md px-3 py-1.5', choice.whose === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500')}
        >
          {WORDS[id].choice}
        </button>
      ))}
    </div>
  )
}

/** "2 more with your team", which shows them. Nothing when none are left out. */
export function MoreWithTeam({ choice, rows }: { choice: Choice; rows: { in_charge?: string | null }[] }) {
  const more = choice.more(rows)
  return more ? (
    <button type="button" onClick={() => choice.choose('team')} className="mr-4 mt-3 text-xs font-medium text-slate-500 hover:text-ink">
      {more}
    </button>
  ) : null
}

/** The teammate who has it. Nothing when it is mine or nobody's. */
export function Who({ children }: { children: ReactNode }) {
  return children ? <span className="inline-block max-w-32 shrink-0 truncate rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{children}</span> : null
}

import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { useSession } from '@/app/ctx'
import { Text } from '@/components/text'
import { Choices } from '@/components/ui'
import { api, recall, remember } from '@/lib/api'
import { pick, type Teammate, whoHas, type Whose, withTeam, WORDS } from '@/lib/whose'

const KEY = 'whose'

/** The Just me / My team choice, shared by Today and Needs review and remembered on this phone. */
export function useWhose() {
  const { location, operator } = useSession()
  const loc = location?.id
  const me = operator?.id ?? null
  const [whose, setWhose] = useState<Whose>('me')
  // null while loading; empty when it could not load.
  const [team, setTeam] = useState<Teammate[] | null>(null)

  useEffect(() => {
    let active = true
    recall(KEY).then((saved) => active && saved === 'team' && setWhose('team')).catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!loc) return
    let active = true
    setTeam(null)
    api.get(loc, 'team').then((r) => active && setTeam(r.team)).catch(() => active && setTeam([]))
    return () => { active = false }
  }, [loc])

  return {
    whose,
    choose: (to: Whose) => { setWhose(to); void Promise.resolve(remember(KEY, to)).catch(() => {}) },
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
  return <Choices options={[{ id: 'me', label: WORDS.me.choice }, { id: 'team', label: WORDS.team.choice }]} value={choice.whose} onChange={choice.choose} />
}

/** "2 more with your team", which shows them. Nothing when none are left out. */
export function MoreWithTeam({ choice, rows }: { choice: Choice; rows: { in_charge?: string | null }[] }) {
  const more = choice.more(rows)
  return more ? (
    <Pressable accessibilityRole="button" onPress={() => choice.choose('team')} className="min-h-[44px] justify-center self-start">
      <Text className="text-xs font-bold text-slate-500">{more}</Text>
    </Pressable>
  ) : null
}

/** The teammate who has it. Nothing when it is mine or nobody's. */
export function Who({ name }: { name: string | null }) {
  return name ? (
    <View className="mt-1 self-start rounded-full bg-slate-100 px-2 py-0.5">
      <Text className="text-xs text-slate-600">{name}</Text>
    </View>
  ) : null
}

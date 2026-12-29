import { Text } from '@/components/text'
import { CallNoteCard, DraftCard, type WaitingDraft } from '@/components/review-cards'
import { Empty, Screen, useLoad } from '@/components/ui'
import { MoreWithTeam, useWhose, WhoseChoice } from '@/components/whose-choice'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import type { CallNote } from '@/lib/call-notes'

/** Everything the AI suggests and a person has not decided yet (src/features/review/NeedsReviewPage.tsx). */
export default function ReviewScreen() {
  const loc = useSession().location?.id ?? ''
  const choice = useWhose()
  const on = useLoad(async () => {
    const [replies, calls] = await Promise.all([api.get(loc, 'conversations/reply-drafts/waiting'), api.get(loc, 'follow-ups/waiting')])
    return { drafts: replies.drafts as WaitingDraft[], calls: calls.followUps as CallNote[] }
  }, [loc])
  const drafts = on.data?.drafts ?? []
  const calls = on.data?.calls ?? []
  const none = on.data && !drafts.length && !calls.length
  return (
    <Screen top title="Needs review" on={on}>
      <Text className="mb-4 text-xs text-slate-500">AI replies and suggested notes. Nothing is sent or saved until you approve it.</Text>
      <WhoseChoice choice={choice} />
      {none && <Empty text="Nothing is waiting for review." />}
      {choice.mine(drafts).map((draft) => (
        <DraftCard key={draft.id} draft={draft} who={choice.who(draft.in_charge)} locationId={loc} onDone={on.reload} />
      ))}
      {choice.mine(calls).map((item) => (
        <CallNoteCard key={item.id} item={item} who={choice.who(item.in_charge)} locationId={loc} onDone={on.reload} />
      ))}
      {!!on.data && !none && !choice.mine([...drafts, ...calls]).length && <Text className="text-sm text-slate-500">Nothing is waiting on you.</Text>}
      <MoreWithTeam choice={choice} rows={[...drafts, ...calls]} />
    </Screen>
  )
}

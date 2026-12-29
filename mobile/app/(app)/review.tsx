import { Text } from '@/components/text'
import { CallNoteCard, DraftCard, type WaitingDraft } from '@/components/review-cards'
import { Empty, Screen, useLoad } from '@/components/ui'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import type { CallNote } from '@/lib/call-notes'

/** Everything the AI suggests and a person has not decided yet (src/features/review/NeedsReviewPage.tsx). */
export default function ReviewScreen() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad(async () => {
    const [replies, calls] = await Promise.all([api.get(loc, 'conversations/reply-drafts/waiting'), api.get(loc, 'follow-ups/waiting')])
    return { drafts: replies.drafts as WaitingDraft[], calls: calls.followUps as CallNote[] }
  }, [loc])
  const none = on.data && !on.data.drafts.length && !on.data.calls.length
  return (
    <Screen top title="Needs review" on={on}>
      <Text className="mb-4 text-xs text-slate-500">AI replies and suggested notes waiting for you. Nothing is sent or saved until you approve it.</Text>
      {none && <Empty text="Nothing is waiting for review." />}
      {on.data?.drafts.map((draft) => <DraftCard key={draft.id} draft={draft} locationId={loc} onDone={on.reload} />)}
      {on.data?.calls.map((item) => <CallNoteCard key={item.id} item={item} locationId={loc} onDone={on.reload} />)}
    </Screen>
  )
}

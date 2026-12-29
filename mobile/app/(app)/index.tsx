import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { Line, NextStepCard, Section } from '@/components/cards'
import { ContactSheet } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import type { WaitingDraft } from '@/components/review-cards'
import { MoreWithTeam, useWhose, Who, WhoseChoice } from '@/components/whose-choice'
import { Icon, type IconName, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import type { CallNote } from '@/lib/call-notes'
import { type Deal, quietText } from '@/lib/deals'
import { money, sinceText } from '@/lib/format'
import { showOnHomeScreen } from '@/lib/home-widget'
import { type Chat, inboxList } from '@/lib/inbox'
import { useAppLock } from '@/lib/lock-context'
import { comingUp, dueLine, dueToday, nextStep, type Task, taskDue, type Visit, waitingLine } from '@/lib/next-step'
import { todayCards } from '@/lib/today'
import { WORDS } from '@/lib/whose'
import { useSession } from '@/app/ctx'
import { COLORS, INK } from '@/lib/colors'

interface Unanswered { id: string; contact_name: string | null; last_message: string | null; last_message_at: string; in_charge: string | null }

const when = (at: string) =>
  new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function TodayScreen() {
  const router = useRouter()
  const { location, operator } = useSession()
  const lock = useAppLock()
  const loc = location?.id ?? ''
  const [pick, setPick] = useState<'text' | 'call' | null>(null)
  const [adding, setAdding] = useState(false)
  const choice = useWhose()
  const [allQuiet, setAllQuiet] = useState(false)

  const on = useLoad(async () => {
    const [inbox, ready, calls, tasks, visits, deals, unanswered, quiet] = await Promise.all([
      api.getConversations(loc),
      api.get(loc, 'conversations/reply-drafts/waiting'),
      api.get(loc, 'follow-ups/waiting'),
      api.get(loc, 'tasks'),
      api.getAppointments(loc),
      api.getDeals(loc),
      api.get(loc, 'conversations/unanswered'),
      api.get(loc, 'opportunities/quiet'),
    ])
    return {
      business: location?.name ?? '',
      waiting: inboxList(inbox.conversations as Chat[], 'waiting'),
      unanswered: unanswered.conversations as Unanswered[],
      drafts: ready.drafts as WaitingDraft[],
      calls: calls.followUps as CallNote[],
      tasks: tasks.tasks as Task[],
      visits: visits.appointments as Visit[],
      deals,
      quiet: quiet as { deals: (Deal & { in_charge: string | null })[]; days: number },
    }
  }, [loc])

  const today = on.data
  const covered = lock.on || lock.locked
  useEffect(() => {
    if (!today) return
    showOnHomeScreen({ business: today.business, cards: todayCards({ ...today, me: operator?.id }), locked: covered })
  }, [today, covered, operator?.id])

  const actions: { label: string; icon: IconName; go: () => void }[] = [
    { label: 'Text', icon: icons.message, go: () => setPick('text') },
    { label: 'Call', icon: icons.call, go: () => setPick('call') },
    { label: 'Contact', icon: icons.addPerson, go: () => setAdding(true) },
    { label: 'Book', icon: icons.calendar, go: () => router.push('/appointment/new') },
    { label: 'Deal', icon: icons.deal, go: () => router.push('/deal/new') },
    { label: 'Task', icon: icons.task, go: () => router.push('/tasks') },
  ]

  const now = new Date()
  const me = operator?.id ?? null
  const next = nextStep(today?.tasks ?? [], me, now)
  const due = dueToday(today?.tasks ?? [], me, now, choice.whose)
  const allDue = dueToday(today?.tasks ?? [], me, now, 'team').map((t) => ({ in_charge: t.assignee }))
  const unanswered = today?.unanswered ?? []
  const chats = choice.mine(unanswered)
  const week = comingUp(today?.visits ?? [], now)
  const visits = choice.mine(week)
  const allCold = today?.quiet.deals ?? []
  const quiet = choice.mine(allCold)
  const waits = waitingLine(choice.mine(today?.drafts ?? []).length, choice.mine(today?.calls ?? []).length)

  return (
    <Screen top title="Today" on={on}>
      <Text className="mb-4 -mt-1 text-xs text-slate-500">{WORDS[choice.whose].today}</Text>
      <WhoseChoice choice={choice} />
      <NextStepCard
        label={next ? `Next step · ${dueLine(next, now)}` : 'Next step'}
        title={next ? next.title : 'Nothing to do right now'}
        detail={next ? `For ${next.contact_name ?? 'a contact'}. ${next.body?.trim() || ''}`.trim() : 'Open tasks you own or nobody owns show up here.'}
        action={next ? { text: 'Open contact', go: () => router.push(`/contact/${next.contact_id}`) } : undefined}
      />

      {!!waits && (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/review')}
          className="mb-4 min-h-[52px] flex-row items-center rounded-2xl border border-suggest-line bg-suggest px-4 active:bg-suggest-button"
        >
          <Icon name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }} size={18} color={COLORS['suggest-ink']} />
          <Text className="ml-2 flex-1 text-sm font-bold text-suggest-ink">{WORDS[choice.whose].waiting}: {waits}</Text>
          <Text className="text-sm font-bold text-suggest-ink">Review</Text>
        </Pressable>
      )}

      <View className="-mx-1 mb-4 flex-row">
        {actions.map((action) => (
          <View key={action.label} className="flex-1 p-0.5">
            <Pressable accessibilityRole="button" onPress={action.go} className="min-h-[60px] items-center justify-center rounded-xl border border-slate-200 bg-surface active:bg-slate-100">
              <Icon name={action.icon} color={INK} size={20} />
              <Text className="mt-1 text-xs text-ink" numberOfLines={1}>{action.label}</Text>
            </Pressable>
          </View>
        ))}
      </View>

      <Section title={`Waiting for a reply (${chats.length})`} more={{ text: 'All conversations', go: () => router.push('/inbox') }}>
        {!unanswered.length && <Text className="py-2 text-sm text-slate-500">Every customer has had a reply.</Text>}
        {chats.map((chat, n) => (
          <Line
            key={chat.id}
            first={!n}
            icon={<Icon name={icons.message} size={17} color={COLORS.slate[400]} />}
            onPress={() => router.push(`/conversation/${chat.id}`)}
            below={<>
              {!!chat.last_message && <Text className="text-sm text-slate-600" numberOfLines={1}>“{chat.last_message}”</Text>}
              <Who name={choice.who(chat.in_charge)} />
            </>}
          >
            <Text className="text-sm text-slate-500">
              <Text className="text-sm font-bold text-ink">{chat.contact_name ?? 'Someone'}</Text> wrote {sinceText(chat.last_message_at)}, no reply sent
            </Text>
          </Line>
        ))}
        <MoreWithTeam choice={choice} rows={unanswered} />
      </Section>

      <Section title="Coming up this week" more={{ text: 'Calendar', go: () => router.push('/calendar') }}>
        {!week.length && <Text className="py-2 text-sm text-slate-500">No bookings in the next 7 days.</Text>}
        {visits.map((visit, n) => (
          <Line
            key={visit.id}
            first={!n}
            icon={<Icon name={icons.calendar} size={17} color={COLORS.slate[400]} />}
            onPress={() => router.push(`/appointment/${visit.id}`)}
            below={<>
              <Text className="text-xs text-slate-500">{when(visit.starts_at)}{visit.contact_name ? ` · ${visit.contact_name}` : ''}</Text>
              <Who name={choice.who(visit.in_charge)} />
            </>}
          >
            <Text className="text-sm text-ink">{visit.title}</Text>
          </Line>
        ))}
        <MoreWithTeam choice={choice} rows={week} />
      </Section>

      <Section title={`Due today or late (${due.length})`} more={{ text: 'All tasks', go: () => router.push('/tasks') }}>
        {!allDue.length && <Text className="py-2 text-sm text-slate-500">Nothing due today.</Text>}
        {due.map((task, n) => (
          <Line
            key={task.id}
            first={!n}
            icon={<Icon name={icons.task} size={17} color={COLORS.slate[400]} />}
            onPress={() => router.push(`/contact/${task.contact_id}`)}
            below={<>
              <Text className={`text-xs ${taskDue(task, now) === 'overdue' ? 'text-rose-600' : 'text-slate-500'}`}>
                {dueLine(task, now)}{task.contact_name ? ` · ${task.contact_name}` : ''}
              </Text>
              <Who name={choice.who(task.assignee)} />
            </>}
          >
            <Text className="text-sm text-ink">{task.title}</Text>
          </Line>
        ))}
        <MoreWithTeam choice={choice} rows={allDue} />
      </Section>

      <Section title={`Deals going quiet (${quiet.length})`} more={{ text: 'All deals', go: () => router.push('/pipelines') }}>
        <Text className="py-2 text-sm text-slate-500">
          {allCold.length
            ? `No message, call or visit in ${today?.quiet.days} days, and nothing planned. Adding a task with a date takes a deal off this list.`
            : 'No open deal has gone quiet.'}
        </Text>
        {(allQuiet ? quiet : quiet.slice(0, 5)).map((deal, n) => (
          <Line
            key={deal.id}
            first={!n}
            icon={<Icon name={icons.deal} size={17} color={COLORS.slate[400]} />}
            onPress={() => router.push(`/contact/${deal.contact_id}`)}
            below={<>
              <Text className="text-xs text-amber-700">{quietText(deal.quiet_since, now)}{deal.contact_name ? ` · ${deal.contact_name}` : ''}</Text>
              <Who name={choice.who(deal.in_charge)} />
            </>}
          >
            <Text className="text-sm text-ink">{deal.name}{Number(deal.value_cents) > 0 ? ` · ${money(Number(deal.value_cents))}` : ''}</Text>
          </Line>
        ))}
        {!allQuiet && quiet.length > 5 && (
          <Pressable accessibilityRole="button" onPress={() => setAllQuiet(true)} className="min-h-[44px] justify-center self-start">
            <Text className="text-xs font-bold text-slate-500">Show all {quiet.length}</Text>
          </Pressable>
        )}
        <MoreWithTeam choice={choice} rows={allCold} />
      </Section>

      <PickContact
        open={pick !== null}
        title={pick === 'call' ? 'Who do you want to call?' : 'Who do you want to text?'}
        locationId={loc}
        onClose={() => setPick(null)}
        onPick={(contact) => { const then = pick; setPick(null); router.push(`/contact/${contact.id}?then=${then}`) }}
      />
      <ContactSheet open={adding} contact={null} locationId={loc} onClose={() => setAdding(false)} onSaved={(contact, created) => { setAdding(false); router.push(`/contact/${contact.id}${created ? '' : '?already=1'}`) }} />
    </Screen>
  )
}

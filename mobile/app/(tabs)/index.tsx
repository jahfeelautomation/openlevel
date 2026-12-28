import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { CallNoteSheet } from '@/components/call-note-sheet'
import { ContactSheet } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { Heading, Icon, type IconName, LIME, Row, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import type { CallNote } from '@/lib/call-notes'
import { ago } from '@/lib/format'
import { showOnHomeScreen } from '@/lib/home-widget'
import { type Chat, inboxList, inboxRow } from '@/lib/inbox'
import { useAppLock } from '@/lib/lock-context'
import { type TodayCard, todayCards } from '@/lib/today'
import { useSession } from '../ctx'

const LOOK: Record<TodayCard['id'], { icon: IconName; path: '/inbox' | '/calendar' | '/tasks' | '/pipelines' }> = {
  waiting: { icon: icons.message, path: '/inbox' },
  visits: { icon: icons.calendar, path: '/calendar' },
  tasks: { icon: icons.task, path: '/tasks' },
  deals: { icon: icons.deal, path: '/pipelines' },
}

interface Draft { id: string; conversation_id: string; contact_name: string | null; draft_text: string }

export default function TodayScreen() {
  const router = useRouter()
  const { location, operator } = useSession()
  const lock = useAppLock()
  const loc = location?.id ?? ''
  const [pick, setPick] = useState<'text' | 'call' | null>(null)
  const [adding, setAdding] = useState(false)
  const [checking, setChecking] = useState<CallNote | null>(null)

  const on = useLoad(async () => {
    const [inbox, ready, calls, tasks, visits, deals] = await Promise.all([
      api.getConversations(loc),
      api.get(loc, 'conversations/reply-drafts/waiting'),
      api.get(loc, 'follow-ups/waiting'),
      api.get(loc, 'tasks'),
      api.getAppointments(loc),
      api.getDeals(loc),
    ])
    return {
      business: location?.name ?? '',
      waiting: inboxList(inbox.conversations as Chat[], 'waiting'),
      drafts: ready.drafts as Draft[],
      calls: calls.followUps as CallNote[],
      tasks: tasks.tasks,
      visits: visits.appointments,
      deals,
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

  return (
    <Screen tab title="Today" on={on}>
      <View className="flex-row flex-wrap -mx-1.5">
        {on.data && todayCards({ ...on.data, me: operator?.id }).map((card) => (
          <View key={card.id} className="w-1/2 p-1.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${card.title}: ${card.value}. ${card.detail}`}
              onPress={() => router.push(LOOK[card.id].path)}
              className="bg-zinc-900 rounded-2xl p-4 min-h-[128px] active:bg-zinc-800"
            >
              <View className="flex-row items-center">
                <Text className="text-zinc-400 text-sm flex-1" numberOfLines={1}>{card.title}</Text>
                <Icon name={LOOK[card.id].icon} color={LIME} size={18} />
              </View>
              <Text className="text-white text-3xl font-bold mt-2" numberOfLines={1} adjustsFontSizeToFit>{card.value}</Text>
              <Text className={`text-sm mt-1 ${card.late ? 'text-red-300' : 'text-zinc-400'}`} numberOfLines={2}>{card.detail}</Text>
            </Pressable>
          </View>
        ))}
      </View>

      <View className="flex-row flex-wrap mt-4 -mx-1">
        {actions.map((action) => (
          <View key={action.label} className="w-1/3 p-1">
            <Pressable accessibilityRole="button" onPress={action.go} className="bg-zinc-900 rounded-xl min-h-[72px] items-center justify-center active:bg-zinc-800">
              <Icon name={action.icon} color="#ffffff" />
              <Text className="text-white text-sm mt-1">{action.label}</Text>
            </Pressable>
          </View>
        ))}
      </View>

      {!!on.data?.drafts.length && (
        <View className="mt-6">
          <Heading>Replies ready to check</Heading>
          <View className="-mx-4">
            {on.data.drafts.slice(0, 3).map((draft) => (
              <Row key={draft.id} icon={icons.draft} title={draft.contact_name || 'Customer'} detail={draft.draft_text} onPress={() => router.push(`/conversation/${draft.conversation_id}`)} />
            ))}
          </View>
        </View>
      )}

      {!!on.data?.calls.length && (
        <View className="mt-6">
          <Heading>Notes from calls to check</Heading>
          <View className="-mx-4">
            {on.data.calls.slice(0, 5).map((item) => (
              <Row key={item.id} icon={icons.call} title={item.contact_name || 'Customer'} detail={item.next_step || item.note || ''} onPress={() => setChecking(item)} />
            ))}
          </View>
        </View>
      )}

      {!!on.data?.waiting.length && (
        <View className="mt-6">
          <Heading>Waiting longest</Heading>
          <View className="-mx-4">
            {on.data.waiting.slice(0, 5).map((chat) => {
              const row = inboxRow(chat)
              return (
                <Row
                  key={chat.id}
                  icon={icons.message}
                  title={row.who}
                  detail={row.what}
                  right={chat.last_message_at ? <Text className="text-zinc-400 text-xs">{ago(chat.last_message_at)}</Text> : undefined}
                  onPress={() => router.push(`/conversation/${chat.id}`)}
                />
              )
            })}
          </View>
        </View>
      )}

      <PickContact
        open={pick !== null}
        title={pick === 'call' ? 'Who do you want to call?' : 'Who do you want to text?'}
        locationId={loc}
        onClose={() => setPick(null)}
        onPick={(contact) => { const then = pick; setPick(null); router.push(`/contact/${contact.id}?then=${then}`) }}
      />
      <CallNoteSheet item={checking} locationId={loc} onClose={() => setChecking(null)} onDone={on.reload} />
      <ContactSheet open={adding} contact={null} locationId={loc} onClose={() => setAdding(false)} onSaved={(contact, created) => { setAdding(false); router.push(`/contact/${contact.id}${created ? '' : '?already=1'}`) }} />
    </Screen>
  )
}

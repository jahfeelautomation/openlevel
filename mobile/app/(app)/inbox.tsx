import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { Choices, Empty, Icon, GREEN, pull, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'
import { type Chat, type InboxFilter, inboxList, inboxRow } from '@/lib/inbox'
import { channelLabel, isSocial } from '@/lib/social'
import { useSession } from '@/app/ctx'
import { INK } from '@/lib/colors'

const EMPTY: Record<InboxFilter, string> = {
  open: 'No open conversations.',
  waiting: 'Nobody is waiting on a reply.',
  mine: 'No open conversations are assigned to you.',
  closed: 'No closed conversations.',
}

export default function InboxScreen() {
  const router = useRouter()
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const [show, setShow] = useState<InboxFilter>('open')
  const [picking, setPicking] = useState(false)

  // Opened from the app icon's "Text someone".
  const { text } = useLocalSearchParams<{ text?: string }>()
  useEffect(() => {
    if (!text || !location?.id) return
    router.setParams({ text: undefined })
    setPicking(true)
  }, [text, location?.id, router])
  const on = useLoad<{ chats: Chat[]; drafted: Set<string> }>(async () => {
    const [{ conversations }, ready] = await Promise.all([
      api.getConversations(loc),
      api.get(loc, 'conversations/reply-drafts/waiting').catch(() => ({ drafts: [] })),
    ])
    return { chats: conversations, drafted: new Set(ready.drafts.map((d: { conversation_id: string }) => d.conversation_id)) }
  }, [loc])

  const chats = on.data?.chats ?? []
  const waiting = inboxList(chats, 'waiting').length

  return (
    <Screen
      top
      title="Inbox"
      on={on}
      scroll={false}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel="New text" className="w-12 h-12 items-center justify-center" onPress={() => setPicking(true)}>
          <Icon name={icons.edit} color={INK} />
        </Pressable>
      }
    >
      <View className="px-4 pt-3">
        <Choices
          options={[
            { id: 'open', label: 'Open' },
            { id: 'waiting', label: waiting ? `Waiting ${waiting}` : 'Waiting' },
            { id: 'mine', label: 'Mine' },
            { id: 'closed', label: 'Closed' },
          ]}
          value={show}
          onChange={(id) => setShow(id as InboxFilter)}
        />
      </View>
      <FlatList
        data={inboxList(chats, show, operator?.id)}
        keyExtractor={(chat) => chat.id}
        refreshControl={pull(on)}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        ListEmptyComponent={<Empty icon={icons.inbox} text={EMPTY[show]} />}
        renderItem={({ item }) => {
          const row = inboxRow(item)
          const drafted = on.data?.drafted.has(item.id)
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${row.who}. ${row.what}${row.waiting ? '. Waiting on a reply' : ''}`}
              onPress={() => router.push(`/conversation/${item.id}`)}
              className="px-4 py-3 min-h-[72px] border-b border-slate-200 flex-row items-center active:bg-surface"
            >
              <View className="w-11 h-11 rounded-full bg-slate-100 items-center justify-center mr-3">
                <Text className="text-ink text-base font-bold">{row.who.replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase()}</Text>
              </View>
              <View className="flex-1">
                <View className="flex-row items-center">
                  <Text className={`flex-1 text-base ${row.waiting ? 'text-ink font-bold' : 'text-slate-700 font-medium'}`} numberOfLines={1}>{row.who}</Text>
                  {!!item.last_message_at && <Text className="text-slate-500 text-xs ml-2">{ago(item.last_message_at)}</Text>}
                </View>
                <Text className={`text-sm mt-0.5 ${row.waiting ? 'text-slate-700' : 'text-slate-500'}`} numberOfLines={2}>{row.what}</Text>
                {(row.problem || drafted || isSocial(item)) && (
                  <View className="flex-row mt-1 gap-3">
                    {!!row.problem && <Text className="text-rose-600 text-xs font-semibold">{row.problem}</Text>}
                    {drafted && <Text className="text-brand-500 text-xs font-semibold">Reply ready to check</Text>}
                    {isSocial(item) && <Text className="text-slate-500 text-xs">{channelLabel(item)}</Text>}
                  </View>
                )}
              </View>
              {row.waiting && <View className="w-2.5 h-2.5 rounded-full ml-3" style={{ backgroundColor: GREEN }} />}
            </Pressable>
          )
        }}
      />
      <PickContact
        open={picking}
        title="Who do you want to text?"
        locationId={loc}
        onClose={() => setPicking(false)}
        onPick={(contact) => { setPicking(false); router.push(`/contact/${contact.id}?then=text`) }}
      />
    </Screen>
  )
}

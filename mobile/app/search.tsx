import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { SectionList, Text, View } from 'react-native'
import { icons } from '@/components/icons'
import { Empty, Field, Row, Screen, useLoad } from '@/components/ui'
import { api, recall, remember } from '@/lib/api'
import { type Found, keepSearch, searchAll } from '@/lib/search'
import { useSession } from './ctx'

const LOOK = { contact: icons.person, conversation: icons.message, deal: icons.deal }

export default function SearchScreen() {
  const router = useRouter()
  const { location } = useSession()
  const loc = location?.id ?? ''
  // Kept per business: a customer's name searched in one never shows in another.
  const key = `searches_${loc}`
  const [text, setText] = useState('')
  const [last, setLast] = useState<string[]>([])
  const on = useLoad(async () => {
    const [people, inbox, deals] = await Promise.all([api.getContacts(loc), api.getConversations(loc), api.getDeals(loc)])
    return { contacts: people.contacts, chats: inbox.conversations, deals }
  }, [loc])

  useEffect(() => {
    recall(key).then((saved) => setLast(saved ? JSON.parse(saved) : [])).catch(() => {})
  }, [key])

  const open = (found: Found) => {
    const next = keepSearch(last, text)
    setLast(next)
    remember(key, JSON.stringify(next)).catch(() => {})
    router.push(found.path as never)
  }

  return (
    <Screen title="Search" on={on} scroll={false}>
      <View className="px-4 pt-3">
        <Field label="Name, number, message or deal" value={text} onChangeText={setText} autoFocus autoCorrect={false} returnKeyType="search" />
      </View>
      <SectionList
        sections={on.data ? searchAll(on.data, text) : []}
        keyExtractor={(found) => found.kind + found.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-zinc-400">{section.title}</Text>}
        renderItem={({ item }) => <Row icon={LOOK[item.kind]} title={item.title} detail={item.detail} onPress={() => open(item)} />}
        ListEmptyComponent={
          text.trim() ? <Empty icon={icons.search} text={`Nothing found for "${text.trim()}".`} /> : (
            <View>
              {last.length > 0 && <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-zinc-400">Recent</Text>}
              {last.map((one) => <Row key={one} icon={icons.search} title={one} onPress={() => setText(one)} />)}
            </View>
          )
        }
      />
    </Screen>
  )
}

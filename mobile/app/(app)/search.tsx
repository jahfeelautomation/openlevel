import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { SectionList, View } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { Empty, Field, Row, Screen, useLoad } from '@/components/ui'
import { api, recall, remember } from '@/lib/api'
import { type Found, type FoundMessage, keepSearch, searchAll } from '@/lib/search'
import { useSession } from '@/app/ctx'

const LOOK = { contact: icons.person, conversation: icons.message, deal: icons.deal, message: icons.message }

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

  // Words inside older messages come from the server, a moment after the typing stops.
  const words = text.trim()
  const [older, setOlder] = useState<{ words: string; found: FoundMessage[]; failed?: boolean }>({ words: '', found: [] })
  useEffect(() => {
    if (!loc || words.length < 2) return
    let stale = false
    const wait = setTimeout(() => {
      api.change(loc, 'POST', 'conversations/search', { text: words })
        .then(({ found }) => { if (!stale) setOlder({ words, found }) })
        .catch(() => { if (!stale) setOlder({ words, found: [], failed: true }) })
    }, 300)
    return () => {
      stale = true
      clearTimeout(wait)
      setOlder({ words: '', found: [] })
    }
  }, [loc, words])
  const answered = words.length < 2 || older.words === words
  const nothing = !answered
    ? 'Searching messages…'
    : older.failed ? 'Could not search older messages. Check your connection and try again.' : `Nothing found for "${words}".`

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
        sections={on.data ? searchAll(on.data, text, older.words === words ? older.found : []) : []}
        keyExtractor={(found) => found.kind + found.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-slate-500">{section.title}</Text>}
        renderItem={({ item }) => <Row icon={LOOK[item.kind]} title={item.title} detail={item.detail} onPress={() => open(item)} />}
        ListEmptyComponent={
          words ? <Empty icon={icons.search} text={nothing} /> : (
            <View>
              {last.length > 0 && <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-slate-500">Recent</Text>}
              {last.map((one) => <Row key={one} icon={icons.search} title={one} onPress={() => setText(one)} />)}
            </View>
          )
        }
      />
    </Screen>
  )
}

import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { useMemo, useState } from 'react'
import { FlatList, View } from 'react-native'
import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Empty, errorText, Field, Problem, pull, Row, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { contactLine } from '@/lib/merge'
import { personName, searchPeople } from '@/lib/people'
import { useSession } from '@/app/ctx'

/** People taken off the contact list, newest first, each with a way back. */
export default function ArchivedScreen() {
  const router = useRouter()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<Contact[]>(async () => (await api.get(loc, '/contacts/archived')).contacts, [loc])
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const people = useMemo(() => searchPeople(on.data ?? [], search), [on.data, search])

  const bringBack = async (id: string) => {
    setBusy(id)
    setProblem(null)
    try {
      await api.change(loc, 'POST', `/contacts/${id}/restore`)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      await on.reload()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Screen title="Archived" on={on} scroll={false}>
      <View className="px-4 pt-3">
        <Field
          label="Search"
          value={search}
          onChangeText={setSearch}
          placeholder="Name, number, email or tag"
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
        />
        <Problem text={problem} />
      </View>
      <FlatList
        data={people}
        extraData={busy}
        keyExtractor={(person) => person.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={pull(on)}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderItem={({ item }) => (
          <View className="px-4">
            <Row
              title={personName(item)}
              detail={contactLine(item)}
              icon={icons.person}
              right={
                <Button title="Bring back" tone="quiet" busy={busy === item.id} disabled={!!busy} onPress={() => void bringBack(item.id)} />
              }
              onPress={() => router.push(`/contact/${item.id}`)}
            />
          </View>
        )}
        ListEmptyComponent={<Empty icon={icons.people} text={search ? 'Nobody matches that.' : 'Nobody is archived.'} />}
      />
    </Screen>
  )
}

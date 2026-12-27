import { Contact as PhoneBook, ContactField } from 'expo-contacts'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { FlatList, Platform, Pressable, View } from 'react-native'
import { type Contact, type ContactDraft, ContactSheet } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Empty, errorText, Field, Icon, Problem, pull, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { personName, phoneLabel, searchPeople } from '@/lib/people'
import { draftFromPhone } from '@/lib/phone-contact'
import { useSession } from '../ctx'

const FIELDS = [ContactField.GIVEN_NAME, ContactField.FAMILY_NAME, ContactField.COMPANY, ContactField.PHONES, ContactField.EMAILS] as const

export default function ContactsScreen() {
  const router = useRouter()
  const { add } = useLocalSearchParams<{ add?: string }>()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<Contact[]>(async () => (await api.getContacts(loc)).contacts, [loc])
  const doubles = useLoad<number>(async () => (await api.get(loc, '/contacts/duplicates')).pairs.length, [loc])
  const [search, setSearch] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [draft, setDraft] = useState<ContactDraft | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const people = useMemo(() => searchPeople(on.data ?? [], search), [on.data, search])

  const blank = () => setDraft({ name: '', phone: '', email: '' })
  const start = () => (Platform.OS === 'web' ? blank() : setChoosing(true))

  // Opened from the app icon's "Add a contact".
  useEffect(() => {
    if (!add || !loc) return
    router.setParams({ add: undefined })
    blank()
  }, [add, loc, router])

  const fromPhone = async () => {
    setChoosing(false)
    setProblem(null)
    try {
      const picked = await PhoneBook.presentPicker()
      if (picked) setDraft(draftFromPhone(await picked.getDetails(FIELDS)))
    } catch (e) {
      setProblem(errorText(e))
    }
  }

  return (
    <Screen
      title="Contacts"
      tab
      on={on}
      scroll={false}
      right={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a contact"
          className="w-12 h-12 items-center justify-center"
          onPress={start}
        >
          <Icon name={icons.add} color="#ffffff" />
        </Pressable>
      }
    >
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
        {problem && <Problem text={problem} />}
      </View>
      <FlatList
        data={people}
        keyExtractor={(person) => person.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={pull(on)}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderItem={({ item }) => (
          <View className="px-4">
            <Row
              title={personName(item)}
              detail={[item.phones?.[0] && phoneLabel(item.phones[0]), item.emails?.[0]].filter(Boolean).join(' · ')}
              icon={icons.person}
              onPress={() => router.push(`/contact/${item.id}`)}
            />
          </View>
        )}
        ListHeaderComponent={
          doubles.data && !search ? (
            <View className="px-4">
              <Row
                title="Possible duplicates"
                detail={doubles.data === 1 ? '1 pair may be the same person' : `${doubles.data} pairs may be the same person`}
                icon={icons.copy}
                onPress={() => router.push('/duplicates')}
              />
            </View>
          ) : null
        }
        ListEmptyComponent={<Empty icon={icons.people} text={search ? 'Nobody matches that.' : 'No contacts yet.'} />}
      />

      <Sheet open={choosing} title="Add a contact" onClose={() => setChoosing(false)}>
        <Button
          title="Type them in"
          onPress={() => {
            setChoosing(false)
            blank()
          }}
        />
        <Button title="Pick from this phone" tone="quiet" className="mt-3" onPress={() => void fromPhone()} />
      </Sheet>
      <ContactSheet
        open={!!draft}
        contact={null}
        start={draft}
        locationId={loc}
        onClose={() => setDraft(null)}
        onSaved={(contact, created) => router.push(`/contact/${contact.id}${created ? '' : '?already=1'}`)}
      />
    </Screen>
  )
}

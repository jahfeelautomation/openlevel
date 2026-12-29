import { Contact as PhoneBook, ContactField } from 'expo-contacts'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, Platform, Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { BulkSheet } from '@/components/bulk-sheet'
import { type Contact, type ContactDraft, ContactSheet } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Empty, errorText, Field, Icon, Problem, pull, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { toggleShown } from '@/lib/bulk'
import { personName, phoneLabel, searchPeople } from '@/lib/people'
import { draftFromPhone } from '@/lib/phone-contact'
import { readablePhoto, takePhoto } from '@/lib/take-photo'
import { useSession } from '@/app/ctx'
import { INK } from '@/lib/colors'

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
  const [reading, setReading] = useState<'camera' | 'library' | null>(null)
  const [cardProblem, setCardProblem] = useState<string | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null)
  const [changing, setChanging] = useState(false)
  const people = useMemo(() => searchPeople(on.data ?? [], search), [on.data, search])
  const shown = people.map((person) => person.id)

  // Closing the box, or another way in, means the card being read is no longer wanted.
  const scan = useRef(0)

  // A pick never follows someone into another business.
  useEffect(() => {
    setPicked(null)
    setChanging(false)
    scan.current += 1
    setReading(null)
  }, [loc])

  const blank = () => setDraft({ name: '', phone: '', email: '' })
  const start = () => {
    setCardProblem(null)
    if (Platform.OS === 'web') blank()
    else setChoosing(true)
  }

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

  const stopChoosing = () => {
    scan.current += 1
    setReading(null)
    setChoosing(false)
  }

  const fromCard = async (from: 'camera' | 'library') => {
    const mine = ++scan.current
    setCardProblem(null)
    setReading(from)
    try {
      const photo = await takePhoto(from)
      if (!photo || scan.current !== mine) return
      const card = await api.readCard(loc, await readablePhoto(photo.uri))
      if (scan.current !== mine) return
      setChoosing(false)
      setDraft(card)
    } catch (e) {
      if (scan.current === mine) setCardProblem(errorText(e))
    } finally {
      if (scan.current === mine) setReading(null)
    }
  }

  return (
    <Screen
      title="Contacts"
      top
      on={on}
      scroll={false}
      footer={
        picked && (
          <Button
            title={picked.size ? `Change ${picked.size.toLocaleString('en-US')} selected` : 'Tap people to select them'}
            disabled={!picked.size}
            onPress={() => setChanging(true)}
          />
        )
      }
      right={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a contact"
          className="w-12 h-12 items-center justify-center"
          onPress={start}
        >
          <Icon name={icons.add} color={INK} />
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
        {people.length > 0 && (
          <View className="flex-row justify-between -mt-2 mb-1">
            {picked ? (
              <>
                <TextButton
                  title={`Everyone shown (${people.length.toLocaleString('en-US')})`}
                  onPress={() => setPicked(toggleShown(picked, shown))}
                />
                <TextButton title="Done" onPress={() => setPicked(null)} />
              </>
            ) : (
              <TextButton title="Select several" onPress={() => setPicked(new Set())} />
            )}
          </View>
        )}
      </View>
      <FlatList
        data={people}
        extraData={picked}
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
              ticked={picked ? picked.has(item.id) : undefined}
              onPress={() => (picked ? setPicked(toggleShown(picked, [item.id])) : router.push(`/contact/${item.id}`))}
            />
          </View>
        )}
        ListHeaderComponent={
          doubles.data && !search && !picked ? (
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
        ListFooterComponent={
          on.data && !search && !picked ? (
            <View className="px-4">
              <Row title="Archived" detail="People you took off this list" icon={icons.archive} onPress={() => router.push('/archived')} />
            </View>
          ) : null
        }
        ListEmptyComponent={<Empty icon={icons.people} text={search ? 'Nobody matches that.' : 'No contacts yet.'} />}
      />

      <BulkSheet
        open={changing}
        locationId={loc}
        picked={[...(picked ?? [])]}
        onClose={() => setChanging(false)}
        onDone={(left) => {
          setPicked(new Set(left))
          void on.reload()
        }}
      />
      <Sheet open={choosing} title="Add a contact" onClose={stopChoosing}>
        <Button
          title="Type them in"
          onPress={() => {
            stopChoosing()
            blank()
          }}
        />
        <Button title="Scan a business card" tone="quiet" className="mt-3" busy={reading === 'camera'} disabled={!!reading} onPress={() => void fromCard('camera')} />
        <Button title="Use a photo of a card" tone="quiet" className="mt-3" busy={reading === 'library'} disabled={!!reading} onPress={() => void fromCard('library')} />
        <Button title="Pick from this phone" tone="quiet" className="mt-3" disabled={!!reading} onPress={() => void fromPhone()} />
        <Text className="mt-3 text-sm text-slate-600">
          {reading ? 'Reading the card.' : 'AI reads the card. You check the details before anything is saved.'}
        </Text>
        <Problem text={cardProblem} />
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

function TextButton({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" className="min-h-[44px] justify-center active:opacity-70" onPress={onPress}>
      <Text className="text-brand-500 font-semibold">{title}</Text>
    </Pressable>
  )
}

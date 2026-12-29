import { useEffect, useState } from 'react'
import { ActivityIndicator } from 'react-native'
import { Text } from '@/components/text'

import { api } from '@/lib/api'
import { contactLine } from '@/lib/merge'
import { personName, phoneLabel, searchPeople } from '@/lib/people'
import { ContactSheet, type Contact } from './contact-form'
import { icons } from './icons'
import { Button, errorText, Field, GREEN, Problem, Row, Sheet } from './ui'

const SHOWN = 30

/** Choose a customer, or add the one that is missing without leaving. */
export function PickContact({ open, title = 'Who is it for?', locationId, mergeInto, without = mergeInto, onClose, onPick }: {
  open: boolean
  title?: string
  locationId: string
  /** Choosing who to merge into this contact: leaves them out, and shows every phone and email to tell people apart. */
  mergeInto?: string
  /** Someone who cannot be chosen, such as the contact this is about. */
  without?: string
  onClose: () => void
  onPick: (contact: Contact) => void
}) {
  const [people, setPeople] = useState<Contact[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    if (!open) return
    let current = true
    setSearch('')
    setError(null)
    api.getContacts(locationId).then(
      (data) => current && setPeople(data.contacts),
      (e) => current && setError(errorText(e)),
    )
    return () => { current = false }
  }, [open, locationId])

  const found = searchPeople((people ?? []).filter((person) => person.id !== without), search)
  return (
    <>
      <Sheet open={open && !adding} title={title} onClose={onClose}>
        <Field label="Search by name, phone or email" value={search} onChangeText={setSearch} autoCorrect={false} />
        <Problem text={error} />
        {!people && !error && <ActivityIndicator color={GREEN} />}
        {found.slice(0, SHOWN).map((person) => (
          <Row key={person.id} title={personName(person)} detail={mergeInto ? contactLine(person) : phoneLabel(person.phones?.[0] ?? '') || person.emails?.[0]} icon={icons.person} onPress={() => onPick(person)} />
        ))}
        {found.length > SHOWN && <Text className="text-slate-500 text-sm py-3">Keep typing to narrow down {found.length} people.</Text>}
        {!mergeInto && <Button title="Add someone new" tone="quiet" className="mt-4" onPress={() => setAdding(true)} />}
      </Sheet>
      <ContactSheet
        open={open && adding}
        contact={null}
        locationId={locationId}
        onClose={() => setAdding(false)}
        onSaved={(contact) => { setAdding(false); onPick(contact) }}
      />
    </>
  )
}

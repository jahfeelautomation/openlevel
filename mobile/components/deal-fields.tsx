import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '@/components/text'

import { Field, Heading, Row, Choices } from '@/components/ui'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { teamChoices, type Member } from '@/components/tasks'
import { dollars, type DealForm } from '@/lib/deals'
import { personName } from '@/lib/people'

/** Name, amount, customer and owner: the same boxes for a new deal and a saved one. */
export function DealFields({ form, contactName, locationId, team, onChange }: {
  form: DealForm
  contactName: string | null
  locationId: string
  team: Member[]
  onChange: (next: Partial<DealForm> & { contactName?: string | null }) => void
}) {
  const [picking, setPicking] = useState(false)
  return (
    <View>
      <Field label="Deal" value={form.name} onChangeText={(name) => onChange({ name })} placeholder="Back fence replacement" maxLength={200} />
      <Field label="Amount" value={form.amount} onChangeText={(amount) => onChange({ amount })} placeholder="$0" keyboardType="decimal-pad" />
      {dollars(form.amount) === null && <Text className="text-rose-600 px-1 pb-2">Type a dollar amount, like 1250 or 99.50.</Text>}
      <Heading>Customer</Heading>
      <Row
        icon={icons.person}
        title={form.contactId ? contactName ?? 'Customer' : 'Choose a customer'}
        onPress={() => setPicking(true)}
        right={form.contactId ? (
          <Pressable accessibilityRole="button" className="min-h-[44px] px-3 justify-center" onPress={() => onChange({ contactId: null, contactName: null })}>
            <Text className="text-slate-500">Remove</Text>
          </Pressable>
        ) : undefined}
      />
      {team.length > 0 && (
        <>
          <Heading>Who owns it</Heading>
          <Choices options={teamChoices(team)} value={form.assignee} onChange={(assignee) => onChange({ assignee })} />
        </>
      )}
      <PickContact
        open={picking}
        locationId={locationId}
        onClose={() => setPicking(false)}
        onPick={(contact) => { setPicking(false); onChange({ contactId: contact.id, contactName: personName(contact) }) }}
      />
    </View>
  )
}

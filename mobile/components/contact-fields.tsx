import { useState } from 'react'
import { Pressable, View } from 'react-native'

import { Suggestion } from '@/components/cards'
import { FieldBox } from '@/components/field-box'
import { Text } from '@/components/text'
import { Button, Card, Heading, Problem, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { changedFields, type CustomField, foundLine, type FoundField, startingValues, valueText } from '@/lib/custom-fields'

/**
 * The business's own fields on a contact, as on the website's ContactCustomFields.tsx. "Fill from past messages" looks for
 * the empty ones in what was said before, and each value found waits until a person takes it (workflows/find-fields/CONTEXT.md).
 */
export function ContactFields({ locationId, contactId, held, onSaved }: { locationId: string; contactId: string; held: Record<string, unknown>; onSaved: () => void }) {
  const on = useLoad<CustomField[]>(async () => (await api.get(locationId, 'custom-fields')).fields, [locationId])
  const [found, setFound] = useState<FoundField[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [boxes, setBoxes] = useState<Record<string, string> | null>(null)
  const { busy, problem, act, clear } = useAct()
  const fields = on.data ?? []
  if (on.error) return <Problem text="Could not load the custom fields." />
  if (!fields.length) return null

  const save = (key: string, value: unknown) => api.change(locationId, 'PUT', `/contacts/${contactId}/custom-fields/${encodeURIComponent(key)}`, { value })
  const drop = (key: string) => setFound((all) => all.filter((f) => f.key !== key))
  const look = () =>
    act(async () => {
      setNote(null)
      const answer = await api.change(locationId, 'POST', `/contacts/${contactId}/find-fields`)
      setFound(answer.fields)
      if (!answer.fields.length) setNote('Nothing they said fits an empty field.')
    })
  const saveBoxes = () =>
    act(async () => {
      try {
        for (const { key, value } of changedFields(fields, held, boxes ?? {})) {
          await save(key, value)
          drop(key)
        }
        setBoxes(null)
      } finally {
        // One may have been saved before another was refused.
        onSaved()
      }
    })

  return (
    <View>
      <Heading>Custom fields</Heading>
      <Card className="mb-4">
        {fields.map((field) => (
          <View key={field.key} className="flex-row justify-between gap-4 py-1.5">
            <Text className="text-slate-500 text-base">{field.label}</Text>
            <Text selectable className={`flex-1 text-right text-base ${valueText(held[field.key]) ? 'text-ink' : 'text-slate-500'}`}>
              {valueText(held[field.key]) || 'Empty'}
            </Text>
          </View>
        ))}
        {!boxes && !!problem && <View className="mt-2"><Problem text={problem} /></View>}
        {!!note && <Text className="text-slate-500 text-sm mt-2">{note}</Text>}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit custom fields"
          onPress={() => { clear(); setBoxes(startingValues(fields.map(({ key }) => ({ key, value: held[key] })))) }}
          className="min-h-[44px] justify-center"
        >
          <Text className="text-brand-500 text-base">Edit</Text>
        </Pressable>
        {!found.length && fields.some(({ key }) => !valueText(held[key])) && <Button title="Fill from past messages" tone="quiet" busy={busy && !boxes} onPress={look} />}
      </Card>
      {found.map((one) => (
        <View key={one.key} className="mb-4">
          <Suggestion state="Not saved" note={`${one.label}: ${valueText(one.value)}`}>
            <Text className="mb-3 text-sm text-slate-600">{`“${one.quote}” ${foundLine(one)}`}</Text>
            <Button title="Approve and save" disabled={busy} onPress={() => act(async () => { await save(one.key, one.value); drop(one.key); onSaved() })} />
            <Button title="Dismiss" tone="quiet" className="mt-2" disabled={busy} onPress={() => drop(one.key)} />
          </Suggestion>
        </View>
      ))}
      <Sheet open={!!boxes} title="Custom fields" onClose={() => setBoxes(null)}>
        {fields.map((field) => (
          <FieldBox key={field.key} field={field} value={boxes?.[field.key] ?? ''} none="Empty" onChange={(value) => setBoxes((all) => ({ ...all, [field.key]: value }))} />
        ))}
        <Problem text={problem} />
        <Button title="Save" busy={busy} onPress={saveBoxes} />
      </Sheet>
    </View>
  )
}

import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, View } from 'react-native'

import { Text } from '@/components/text'
import { Button, Card, Problem, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { type Recap, type RecapSource, recapNote, recapParts, sourceName, sourcePath } from '@/lib/recap'

/**
 * Who this contact is, what happened and what is next, each line with its source, as on the website's ContactRecap.tsx.
 * Opening the screen only reads the saved one. The AI writes only when a person presses the button.
 * `changed` differs once the contact's records do, so an old recap says so. `onHere` opens a source this screen shows itself.
 */
export function RecapCard({ locationId, contactId, changed, onHere }: { locationId: string; contactId: string; changed: string; onHere: (source: RecapSource) => void }) {
  const router = useRouter()
  const path = `/contacts/${contactId}/recap`
  const on = useLoad<{ recap: Recap | null; canWrite: boolean }>(() => api.get(locationId, path), [locationId, contactId, changed])
  const { busy, problem, act } = useAct()
  const [written, setWritten] = useState<{ recap: Recap; changed: string } | null>(null)

  const recap = written?.changed === changed ? written.recap : (on.data?.recap ?? null)
  const write = () =>
    act(async () => {
      const answer = await api.change(locationId, 'POST', path)
      setWritten({ recap: answer.recap, changed })
    })
  const trouble = problem ?? (on.error ? 'Could not load the recap.' : null)
  if (!trouble && !recap && !on.data?.canWrite) return null

  return (
    <Card className="mb-4">
      <Text className="text-ink text-lg font-bold" accessibilityRole="header">Recap</Text>
      <Text className="text-slate-500 text-xs mt-0.5">{recapNote(recap)}</Text>
      {!!trouble && <View className="mt-3"><Problem text={trouble} /></View>}
      {recapParts(recap?.lines ?? []).map((part) => (
        <View key={part.title} className="mt-3">
          <Text className="text-ink text-sm font-bold">{part.title}</Text>
          {part.lines.map((line) => (
            <View key={line.text} className="mt-1">
              <Text className="text-slate-700 text-base">{line.text}</Text>
              <View className="flex-row flex-wrap">
                {line.sources.map((source) => source.kind === 'details' ? (
                  <Text key="details" className="mr-4 py-3 text-slate-500 text-sm">{sourceName(source)}</Text>
                ) : (
                  <Pressable
                    key={source.kind + source.id}
                    accessibilityRole="link"
                    className="mr-4 min-h-[44px] justify-center active:opacity-60"
                    onPress={() => {
                      const to = sourcePath(source)
                      if (to) router.push(to as never)
                      else onHere(source)
                    }}
                  >
                    <Text className="text-brand-500 text-sm underline">{sourceName(source)}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </View>
      ))}
      {on.data?.canWrite && !recap?.fresh && (
        <Button title={recap ? 'Update the recap' : 'Write a recap'} tone="quiet" busy={busy} onPress={write} className="mt-3" />
      )}
    </Card>
  )
}

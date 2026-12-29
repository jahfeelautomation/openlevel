import { useState } from 'react'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { changesTo, emptyIsNone } from '@/lib/setup'
import { Text } from './text'
import { Toggle } from './toggle'
import { Button, Card, Field, Heading, Problem, useLoad } from './ui'
import { useAct } from './use-act'
import { useKeepChanges } from './use-keep-changes'

export interface Status { connected: boolean; reason?: string }

/**
 * One settings page: what is saved, what has been changed on screen, and saving only the changes.
 * `path` is the page's address under settings/.
 */
export function useSettings<T extends object>(path: string, { method = 'PATCH', read = (answer) => answer }: { method?: 'PATCH' | 'PUT'; read?: (answer: any) => T } = {}) {
  const session = useSession()
  const loc = session.location?.id ?? ''
  const on = useLoad<T>(async () => read(await api.get(loc, `settings/${path}`)), [loc, path])
  const [edits, setEdits] = useState<Partial<T>>({})
  const { busy, problem, act } = useAct()
  const value = on.data ? { ...on.data, ...edits } : null
  const changes = on.data ? changesTo(on.data, { ...on.data, ...edits }) : {}
  const changed = Object.keys(changes).length > 0
  useKeepChanges(changed)
  /** `tidy` turns what was typed into what the server keeps, or throws with what is wrong. */
  const save = (tidy: (changes: Partial<T>) => object = emptyIsNone) =>
    act(async () => {
      on.setData(read(await api.change(loc, method, `settings/${path}`, tidy(changes as Partial<T>))))
      setEdits({})
    })
  return { loc, slug: session.location?.client_slug ?? session.location?.slug ?? 'business', owner: session.operator?.role === 'owner', on, value, changed, busy, problem, save, edit: (next: Partial<T>) => setEdits((was) => ({ ...was, ...next })) }
}

export function SaveBar({ page, onSave }: { page: { busy: boolean; changed: boolean; problem: string | null }; onSave: () => void }) {
  return (
    <View>
      <Problem text={page.problem} />
      <Button title={page.changed ? 'Save' : 'Saved'} busy={page.busy} disabled={!page.changed} onPress={onSave} />
    </View>
  )
}

/** Whether it really works right now, in the server's words. `changed` means the answer is for the old choice. */
export function Connection({ title, status, changed }: { title: string; status: Status; changed?: boolean }) {
  return (
    <Card>
      <Text className="text-base font-bold text-ink">{title}</Text>
      {changed ? (
        <Text className="text-sm text-slate-500">Save to check the connection.</Text>
      ) : (
        <Text className={`text-sm font-bold ${status.connected ? 'text-emerald-700' : 'text-amber-700'}`}>{status.connected ? 'Connected' : 'Not connected'}</Text>
      )}
      {!changed && !status.connected && !!status.reason && <Text className="mt-1 text-sm text-slate-600">{status.reason[0]!.toUpperCase() + status.reason.slice(1)}</Text>}
    </Card>
  )
}

/** The names a provider's keys are kept under. The keys themselves are never typed into or shown in the app. */
export function KeyNames({ names }: { names: string[] }) {
  if (!names.length) return null
  return (
    <>
      <Heading>Keys</Heading>
      <Card>
        <Text className="mb-2 text-sm text-slate-600">Keys are never typed into this app. They are kept in the secure vault under these names:</Text>
        {names.map((name) => <Text key={name} selectable className="text-sm text-ink">{name}</Text>)}
      </Card>
    </>
  )
}

/** A setting with a switch beside it. */
export function SwitchRow({ title, detail, value, disabled, onChange }: { title: string; detail?: string; value: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <View className="min-h-[56px] flex-row items-center justify-between py-2">
      <View className="flex-1 pr-3">
        <Text className="text-base font-bold text-ink">{title}</Text>
        {!!detail && <Text className="text-sm text-slate-600">{detail}</Text>}
      </View>
      <Toggle label={title} value={value} disabled={disabled} onChange={onChange} />
    </View>
  )
}

/** The person has to type the exact words before something that costs money or changes a live number. */
export function TypeToConfirm({ words, typed, onType }: { words: string; typed: string; onType: (text: string) => void }) {
  return <Field label={`Type ${words} to confirm`} value={typed} onChangeText={onType} autoCapitalize="characters" autoCorrect={false} />
}

/** Shown to a team member who can look but not change. The server refuses them too. */
export function OwnerOnly({ owner }: { owner: boolean }) {
  return owner ? null : <Text className="mb-3 text-sm text-amber-700">Only an owner can change this.</Text>
}

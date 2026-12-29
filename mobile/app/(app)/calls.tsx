import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, SectionList, View } from 'react-native'
import { Text } from '@/components/text'

import { popUp } from '@/components/ask'
import { Recording } from '@/components/files'
import { icons } from '@/components/icons'
import { Button, Choices, Empty, errorText, GREEN, Icon, Problem, pull, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { callDays, callRow, type CallFilter, type CallItem } from '@/lib/call-list'
import { timeLabel } from '@/lib/format'
import { callInApp } from '@/lib/this-phone'
import { useSession } from '@/app/ctx'

const EMPTY: Record<CallFilter, string> = { all: 'No calls yet.', missed: 'No missed calls.', voicemail: 'No voicemails.' }

export default function CallsScreen() {
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()
  const [show, setShow] = useState<CallFilter>('all')
  const [open, setOpen] = useState<CallItem | null>(null)
  const [calling, setCalling] = useState(false)
  const on = useLoad<CallItem[]>(async () => (await api.get(loc, 'calls')).calls, [loc])
  const row = open && callRow(open)
  const { act, busy, problem, clear } = useAct()
  const theirs = open && (open.direction === 'inbound' ? open.from_number : open.to_number)

  async function callBack(contactId: string) {
    setCalling(true)
    try {
      await api.change(loc, 'POST', 'calls', { contactId })
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setOpen(null)
      popUp('Your phone will ring', 'Pick up and you will be connected.')
      on.reload()
    } catch (e) {
      popUp('The call did not start', errorText(e))
    } finally {
      setCalling(false)
    }
  }

  return (
    <Screen
      top title="Calls" on={on} scroll={false}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel="Keypad" onPress={() => router.push('/dial')} className="h-12 w-12 items-center justify-center">
          <Icon name={icons.keypad} color={GREEN} />
        </Pressable>
      }
    >
      <View className="px-4 pt-3">
        <Choices
          options={[{ id: 'all', label: 'All' }, { id: 'missed', label: 'Missed' }, { id: 'voicemail', label: 'Voicemail' }]}
          value={show}
          onChange={(id) => setShow(id as CallFilter)}
        />
      </View>
      <SectionList
        sections={callDays(on.data ?? [], new Date(), show)}
        keyExtractor={(item) => item.id}
        refreshControl={pull(on)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderSectionHeader={({ section }) => (
          <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-slate-500">{section.title}</Text>
        )}
        renderItem={({ item }) => {
          const line = callRow(item)
          return (
            <Row
              title={line.who}
              detail={`${line.what}, ${timeLabel(item.created_at)}`}
              icon={line.voicemail ? icons.voicemail : line.missed ? icons.missed : icons.call}
              onPress={() => { clear(); setOpen(item) }}
            />
          )
        }}
        ListEmptyComponent={<Empty icon={icons.call} text={EMPTY[show]} />}
      />
      <Sheet open={Boolean(open)} title={row?.who ?? ''} onClose={() => setOpen(null)}>
        {open && row ? (
          <View className="gap-3">
            <Text className="text-base text-slate-600">{`${row.what}, ${timeLabel(open.created_at)}`}</Text>
            {row.playable ? <Recording locationId={loc} callId={open.id} /> : null}
            {open.summary ? <Text className="text-base text-ink">{open.summary}</Text> : null}
            {open.transcript ? <Text selectable className="text-base text-slate-600">{open.transcript}</Text> : null}
            <Problem text={problem} />
            {theirs ? (
              <Button
                title="Call in the app" busy={busy} disabled={calling}
                onPress={() =>
                  void act(() => callInApp({ locationId: loc, phone: theirs, name: open.contact_name, contactId: open.contact_id })).then((ok) => ok && setOpen(null))
                }
              />
            ) : null}
            {open.contact_id ? (
              <>
                <Button tone="quiet" title="Ring my phone and connect us" busy={calling} disabled={busy} onPress={() => callBack(open.contact_id!)} />
                <Button
                  tone="quiet"
                  title="Open contact"
                  onPress={() => {
                    const id = open.contact_id
                    setOpen(null)
                    router.push(`/contact/${id}`)
                  }}
                />
              </>
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </Screen>
  )
}

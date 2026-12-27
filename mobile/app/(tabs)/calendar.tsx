import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, SectionList, Text, View } from 'react-native'

import { icons } from '@/components/icons'
import { Choices, Empty, Icon, pull, Row, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { agenda, statusLabel } from '@/lib/appointments'
import { dayLabel, timeLabel } from '@/lib/format'
import { useSession } from '../ctx'

const DAY = 86_400_000

interface Visit {
  id: string
  title: string
  starts_at: string
  ends_at: string
  status: string
  contact_name: string | null
}

export default function CalendarScreen() {
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()
  const [show, setShow] = useState<'coming' | 'past'>('coming')
  const on = useLoad<Visit[]>(async () => {
    const now = Date.now()
    const { appointments } = await api.getAppointments(loc, new Date(now - 90 * DAY).toISOString(), new Date(now + 180 * DAY).toISOString())
    return appointments
  }, [loc])

  return (
    <Screen
      tab
      title="Calendar"
      on={on}
      scroll={false}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel="Book an appointment" className="w-12 h-12 items-center justify-center" onPress={() => router.push('/appointment/new')}>
          <Icon name={icons.add} color="#ffffff" />
        </Pressable>
      }
    >
      <View className="px-4 pt-3">
        <Choices options={[{ id: 'coming', label: 'Coming up' }, { id: 'past', label: 'Past' }]} value={show} onChange={(id) => setShow(id as typeof show)} />
      </View>
      <SectionList
        sections={agenda(on.data ?? [], new Date(), show)}
        keyExtractor={(item) => item.id}
        refreshControl={pull(on)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderSectionHeader={({ section }) => (
          <Text accessibilityRole="header" className="px-4 pt-5 pb-1 text-sm font-semibold text-zinc-400">{dayLabel(section.data[0]!.starts_at)}</Text>
        )}
        renderItem={({ item }) => (
          <Row
            title={item.title}
            detail={[`${timeLabel(item.starts_at)} to ${timeLabel(item.ends_at)}`, item.contact_name, item.status === 'scheduled' ? null : statusLabel(item.status)].filter(Boolean).join(', ')}
            icon={icons.calendar}
            dim={item.status === 'cancelled'}
            onPress={() => router.push(`/appointment/${item.id}`)}
          />
        )}
        ListEmptyComponent={<Empty icon={icons.calendar} text={show === 'coming' ? 'Nothing is booked.' : 'Nothing in the last 90 days.'} />}
      />
    </Screen>
  )
}

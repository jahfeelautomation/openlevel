import { createEventInCalendarAsync } from 'expo-calendar/legacy'
import * as Haptics from 'expo-haptics'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Alert, Linking, Platform, Text } from 'react-native'

import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Card, Choices, errorText, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { When } from '@/components/when'
import { api } from '@/lib/api'
import { lengthChoices, nextSteps, statusLabel, type AppointmentStatus } from '@/lib/appointments'
import { dayLabel, timeLabel } from '@/lib/format'
import { addressLinks, personName, phoneLabel } from '@/lib/people'
import { useSession } from '../ctx'

interface Appointment {
  id: string
  contact_id: string | null
  title: string
  starts_at: string
  ends_at: string
  status: AppointmentStatus
  location_text: string | null
  notes: string | null
}

const STEP: Record<AppointmentStatus, string> = {
  confirmed: 'Confirm it', cancelled: 'Cancel it', completed: 'It is done', no_show: 'They did not show up', scheduled: 'Put it back',
}
const minutes = (a: Appointment) => Math.round((+new Date(a.ends_at) - +new Date(a.starts_at)) / 60_000)

export default function AppointmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()

  const on = useLoad<{ appointment: Appointment; contact: Contact | null }>(async () => {
    const { appointment } = await api.get(loc, `/calendars/appointments/${id}`)
    const contact = appointment.contact_id ? (await api.getContact(loc, appointment.contact_id)).contact : null
    return { appointment, contact }
  }, [loc, id])

  const [moving, setMoving] = useState(false)
  const [start, setStart] = useState<Date | null>(null)
  const [length, setLength] = useState('60')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const visit = on.data?.appointment
  const contact = on.data?.contact
  const place = visit?.location_text?.trim()

  // `was` makes the server refuse if someone else changed the booking first.
  const save = async (patch: object) => {
    if (!visit) return
    setBusy(true)
    setProblem(null)
    try {
      await api.change(loc, 'PATCH', `/calendars/appointments/${id}`, { ...patch, was: visit.status })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setMoving(false)
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(false)
      on.reload()
    }
  }

  const step = (status: AppointmentStatus) => {
    if (status !== 'cancelled') return void save({ status })
    Alert.alert('Cancel this appointment?', 'The time opens up again for someone else.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel it', style: 'destructive', onPress: () => void save({ status }) },
    ])
  }

  const directions = () => {
    const where = encodeURIComponent(place!)
    if (/^https?:\/\//i.test(place!)) return void Linking.openURL(place!)
    void Linking.openURL(Platform.OS === 'ios' ? `https://maps.apple.com/?q=${where}` : `https://www.google.com/maps/search/?api=1&query=${where}`)
  }

  const toPhone = async () => {
    try {
      await createEventInCalendarAsync({
        title: visit!.title,
        startDate: new Date(visit!.starts_at),
        endDate: new Date(visit!.ends_at),
        ...(place ? { location: place } : {}),
        ...(visit!.notes ? { notes: visit!.notes } : {}),
      })
    } catch (e) {
      Alert.alert('Could not open your calendar', errorText(e))
    }
  }

  return (
    <Screen title="Appointment" on={on}>
      {visit && (
        <>
          <Card>
            <Text className="text-white text-xl font-bold">{visit.title}</Text>
            <Text className="text-white text-base mt-2">{dayLabel(visit.starts_at)}, {timeLabel(visit.starts_at)} to {timeLabel(visit.ends_at)}</Text>
            <Text className={`text-base mt-1 ${visit.status === 'cancelled' || visit.status === 'no_show' ? 'text-red-400' : 'text-lime'}`}>{statusLabel(visit.status)}</Text>
            {!!visit.notes && <Text className="text-zinc-300 text-base mt-3">{visit.notes}</Text>}
          </Card>
          {!moving && <Problem text={problem} />}

          {contact && (
            <>
              <Heading>Customer</Heading>
              <Row title={personName(contact)} detail={phoneLabel(contact.phones?.[0] ?? '')} icon={icons.person} onPress={() => router.push(`/contact/${contact.id}`)} />
              {!!addressLinks(contact).call && <Row title="Call them" icon={icons.call} onPress={() => router.push(`/contact/${contact.id}?then=call`)} />}
              {!!addressLinks(contact).text && <Row title="Text them" icon={icons.message} onPress={() => router.push(`/contact/${contact.id}?then=text`)} />}
            </>
          )}

          <Heading>This appointment</Heading>
          {!!place && <Row title={/^https?:/i.test(place) ? 'Open the link' : 'Get directions'} detail={place} icon={icons.home} onPress={directions} />}
          <Row title="Add to my phone's calendar" icon={icons.calendar} onPress={toPhone} />
          {visit.status !== 'cancelled' && (
            <Row
              title="Move it to another time"
              icon={icons.edit}
              onPress={() => { setProblem(null); setStart(new Date(visit.starts_at)); setLength(String(minutes(visit))); setMoving(true) }}
            />
          )}
          {nextSteps(visit, new Date()).map((status) => (
            <Button key={status} title={STEP[status]} tone={status === 'cancelled' ? 'danger' : status === 'no_show' ? 'quiet' : 'main'} busy={busy} onPress={() => step(status)} className="mt-3" />
          ))}

          <Sheet open={moving} title="Move it" onClose={() => setMoving(false)}>
            <When label="New time" value={start} onChange={setStart} />
            <Heading>How long</Heading>
            <Choices options={lengthChoices(minutes(visit))} value={length} onChange={setLength} />
            <Problem text={problem} />
            <Button
              title="Move it"
              busy={busy}
              disabled={!start}
              className="mt-4"
              onPress={() => save({ startsAt: start!.toISOString(), endsAt: new Date(start!.getTime() + Number(length) * 60_000).toISOString() })}
            />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

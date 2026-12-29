import { createEventInCalendarAsync } from 'expo-calendar/legacy'
import * as Haptics from 'expo-haptics'
import * as Location from 'expo-location'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Linking, Platform, View } from 'react-native'
import { Text } from '@/components/text'

import { popUp } from '@/components/ask'
import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { Button, Card, Choices, errorText, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { RecapCard } from '@/components/recap-card'
import { useSeen } from '@/components/use-seen'
import { type Member, teamChoices } from '@/components/tasks'
import { When } from '@/components/when'
import { api } from '@/lib/api'
import { canCancelRest, canGetReady, checkInStep, checkInText, lengthChoices, nextSteps, statusLabel, visitPerson, type AppointmentStatus } from '@/lib/appointments'
import { dayLabel, timeLabel } from '@/lib/format'
import { addressLinks, personName, phoneLabel } from '@/lib/people'
import { placeNow } from '@/lib/where'
import { useSession } from '@/app/ctx'

interface Appointment {
  id: string
  contact_id: string | null
  title: string
  starts_at: string
  ends_at: string
  status: AppointmentStatus
  location_text: string | null
  notes: string | null
  arrived_at: string | null
  arrived_by_name: string | null
  arrived_lat: number | null
  arrived_lng: number | null
  left_at: string | null
  series_id: string | null
  assignee: string | null
  assignee_name: string | null
}

const STEP: Record<AppointmentStatus, string> = {
  confirmed: 'Confirm it', cancelled: 'Cancel it', completed: 'It is done', no_show: 'They did not show up', scheduled: 'Put it back',
}
const openMap = (where: string) => {
  const q = encodeURIComponent(where)
  void Linking.openURL(Platform.OS === 'ios' ? `https://maps.apple.com/?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`)
}
const minutes = (a: Appointment) => Math.round((+new Date(a.ends_at) - +new Date(a.starts_at)) / 60_000)

export default function AppointmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()

  const on = useLoad<{ appointment: Appointment; contact: Contact | null; team: Member[] }>(async () => {
    const [{ appointment }, { team }] = await Promise.all([api.get(loc, `/calendars/appointments/${id}`), api.get(loc, '/team')])
    const contact = appointment.contact_id ? (await api.getContact(loc, appointment.contact_id)).contact : null
    return { appointment, contact, team }
  }, [loc, id])

  const [moving, setMoving] = useState(false)
  const [picking, setPicking] = useState(false)
  const [start, setStart] = useState<Date | null>(null)
  const [length, setLength] = useState('60')
  // Which button is working, so only that one shows it.
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const visit = on.data?.appointment
  useSeen('appointment', loc, visit?.id)
  const contact = on.data?.contact
  const place = visit?.location_text?.trim()

  const run = async (button: string, change: () => Promise<unknown>) => {
    setBusy(button)
    setProblem(null)
    try {
      await change()
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setMoving(false)
      setPicking(false)
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(null)
      on.reload()
    }
  }

  // `was` makes the server refuse if someone else changed the booking first.
  const save = (button: string, patch: object) => run(button, () => api.change(loc, 'PATCH', `/calendars/appointments/${id}`, { ...patch, was: visit?.status }))

  // The phone's place is read only here, when someone taps the button.
  const arrive = () => run('visit', async () => {
    const here = await placeNow(
      () => Location.requestForegroundPermissionsAsync(),
      // High, because anything less leaves GPS off and finds nothing away from known Wi-Fi.
      () => Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      () => Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000 }),
    )
    await api.change(loc, 'POST', `/calendars/appointments/${id}/arrive`, here)
  })
  const leave = () => run('visit', () => api.change(loc, 'POST', `/calendars/appointments/${id}/leave`))
  const undoArrive = () => popUp('Take back this check-in?', 'The times and the place saved with it are removed.', [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Take it back', style: 'destructive', onPress: () => void run('visit', () => api.change(loc, 'DELETE', `/calendars/appointments/${id}/arrive`)) },
  ])

  const step = (status: AppointmentStatus) => {
    if (status !== 'cancelled') return void save(status, { status })
    if (visit && canCancelRest(visit)) {
      return popUp('Cancel this appointment?', 'It is one of a repeat.', [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Only this one', onPress: () => void save(status, { status }) },
        { text: 'This and later ones', style: 'destructive', onPress: () => void run(status, () => api.change(loc, 'POST', `/calendars/appointments/${id}/cancel-rest`)) },
      ])
    }
    popUp('Cancel this appointment?', 'The time opens up again for someone else.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel it', style: 'destructive', onPress: () => void save(status, { status }) },
    ])
  }

  const directions = () => {
    if (/^https?:\/\//i.test(place!)) return void Linking.openURL(place!)
    openMap(place!)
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
      popUp('Could not open your calendar', errorText(e))
    }
  }

  return (
    <Screen title="Appointment" on={on}>
      {visit && (
        <>
          <Card>
            <Text className="text-ink text-xl font-bold">{visit.title}</Text>
            <Text className="text-ink text-base mt-2">{dayLabel(visit.starts_at)}, {timeLabel(visit.starts_at)} to {timeLabel(visit.ends_at)}</Text>
            <Text className={`text-base mt-1 ${visit.status === 'cancelled' || visit.status === 'no_show' ? 'text-rose-600' : 'text-brand-500'}`}>{statusLabel(visit.status)}</Text>
            {!!visit.notes && <Text className="text-slate-600 text-base mt-3">{visit.notes}</Text>}
          </Card>
          {!moving && !picking && <Problem text={problem} />}

          {checkInStep(visit, new Date()) === 'arrive' && (
            <>
              <Button title="I'm here" busy={busy === 'visit'} disabled={busy !== null} className="mt-3" onPress={arrive} />
              <Text className="text-slate-500 text-sm mt-2">Saves the time, and where you are if you allow it.</Text>
            </>
          )}
          {!!checkInText(visit) && (
            <>
              <Heading>Check-in</Heading>
              <Card><Text className="text-ink text-base">{checkInText(visit)}</Text></Card>
              {checkInStep(visit, new Date()) === 'leave' && <Button title="I'm leaving" busy={busy === 'visit'} disabled={busy !== null} className="mt-3" onPress={leave} />}
              {visit.arrived_lat !== null && visit.arrived_lng !== null && (
                <Row title="See where on a map" icon={icons.home} onPress={() => openMap(`${visit.arrived_lat},${visit.arrived_lng}`)} />
              )}
              <Row title="Take back this check-in" icon={icons.close} onPress={undoArrive} />
            </>
          )}

          {contact && canGetReady(visit, new Date()) && (
            <View className="mt-4">
              <RecapCard title="Get ready" locationId={loc} contactId={contact.id} changed={JSON.stringify([visit, contact])} />
            </View>
          )}
          {contact && (
            <>
              <Heading>Customer</Heading>
              <Row title={personName(contact)} detail={phoneLabel(contact.phones?.[0] ?? '')} icon={icons.person} onPress={() => router.push(`/contact/${contact.id}`)} />
              {!!addressLinks(contact).call && <Row title="Call them" icon={icons.call} onPress={() => router.push(`/contact/${contact.id}?then=call`)} />}
              {!!addressLinks(contact).text && <Row title="Text them" icon={icons.message} onPress={() => router.push(`/contact/${contact.id}?then=text`)} />}
            </>
          )}

          <Heading>This appointment</Heading>
          <Row title={visitPerson(visit)} detail="Tap to change" icon={icons.person} onPress={() => { setProblem(null); setPicking(true) }} />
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
            <Button key={status} title={STEP[status]} tone={status === 'cancelled' ? 'danger' : status === 'no_show' ? 'quiet' : 'main'} busy={busy === status} disabled={busy !== null} onPress={() => step(status)} className="mt-3" />
          ))}

          <Sheet open={moving} title="Move it" onClose={() => setMoving(false)}>
            <When label="New time" value={start} onChange={setStart} />
            <Heading>How long</Heading>
            <Choices options={lengthChoices(minutes(visit))} value={length} onChange={setLength} />
            <Problem text={problem} />
            <Button
              title="Move it"
              busy={busy === 'move'}
              disabled={!start || busy !== null}
              className="mt-4"
              onPress={() => save('move', { startsAt: start!.toISOString(), endsAt: new Date(start!.getTime() + Number(length) * 60_000).toISOString() })}
            />
          </Sheet>

          <Sheet open={picking} title="Who is doing this visit?" onClose={() => setPicking(false)}>
            <Choices
              options={teamChoices(on.data!.team)}
              value={visit.assignee ?? ''}
              onChange={(who) => void run('person', () => api.change(loc, 'PUT', `/calendars/appointments/${id}/assignee`, { assigneeId: who || null }))}
            />
            <Problem text={problem} />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

import * as Haptics from 'expo-haptics'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'

import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { type Member, teamChoices } from '@/components/tasks'
import { TalkField } from '@/components/talk-field'
import { Button, Choices, Empty, errorText, Field, Heading, Problem, Row, Screen, useLoad } from '@/components/ui'
import { When } from '@/components/when'
import { api } from '@/lib/api'
import { bookLabel, lengthChoices, REPEAT_CHOICES, repeatOf, TIMES_CHOICES } from '@/lib/appointments'
import { personName } from '@/lib/people'
import { nextSlot } from '@/lib/when'
import { useKeepChanges } from '@/components/use-keep-changes'
import { useSession } from '@/app/ctx'

interface Calendar {
  id: string
  name: string
  duration_min: number
}

export default function NewAppointmentScreen() {
  const { contactId } = useLocalSearchParams<{ contactId?: string }>()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()

  const on = useLoad<{ calendars: Calendar[]; contact: Contact | null; team: Member[] }>(async () => {
    const [calendars, contact, { team }] = await Promise.all([
      api.getCalendars(loc),
      contactId ? api.getContact(loc, contactId) : null,
      api.get(loc, '/team'),
    ])
    return { calendars: calendars.calendars, contact: contact?.contact ?? null, team }
  }, [loc, contactId])

  const [picked, setPicked] = useState<Contact | null>(null)
  const [picking, setPicking] = useState(false)
  const [calendarId, setCalendarId] = useState('')
  const [title, setTitle] = useState('')
  const [start, setStart] = useState<Date | null>(() => nextSlot(new Date(), 30))
  const [length, setLength] = useState('')
  const [every, setEvery] = useState('')
  const [times, setTimes] = useState('4')
  const [place, setPlace] = useState('')
  const [who, setWho] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Saving keeps the button busy until the new appointment opens, so that move is never questioned.
  useKeepChanges(!busy && !!(title.trim() || place.trim() || notes.trim()))

  const calendars = on.data?.calendars ?? []
  const calendar = calendars.find((c) => c.id === calendarId) ?? calendars[0]
  const own = calendar?.duration_min ?? 60
  const contact = picked ?? on.data?.contact ?? null
  useEffect(() => setLength(String(own)), [own])
  useEffect(() => setProblem(null), [calendarId, start, length, who, every, times])

  const book = async () => {
    if (!calendar || !start) return
    setBusy(true)
    setProblem(null)
    try {
      const { appointment } = await api.change(loc, 'POST', '/calendars/appointments', {
        calendarId: calendar.id,
        title: title.trim() || (contact ? `${calendar.name}: ${personName(contact)}` : calendar.name),
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + Number(length) * 60_000).toISOString(),
        ...(contact ? { contactId: contact.id } : {}),
        ...(who ? { assigneeId: who } : {}),
        ...(place.trim() ? { locationText: place.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...repeatOf(every, times),
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      router.replace(`/appointment/${appointment.id}`)
    } catch (e) {
      setProblem(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Screen title="Book an appointment" on={on}>
      {!calendar ? (
        <Empty icon={icons.calendar} text="This business has no calendar yet. Add one on the website under Calendars, then book from here." />
      ) : (
        <>
          <Row title={contact ? personName(contact) : 'Choose a customer'} detail={contact ? 'Tap to change' : 'Optional'} icon={icons.person} onPress={() => setPicking(true)} />
          {calendars.length > 1 && (
            <>
              <Heading>Calendar</Heading>
              <Choices options={calendars.map((c) => ({ id: c.id, label: c.name }))} value={calendar.id} onChange={setCalendarId} />
            </>
          )}
          <Field label="What is it for?" value={title} onChangeText={setTitle} placeholder={calendar.name} maxLength={200} />
          <When label="When" value={start} onChange={setStart} />
          <Heading>How long</Heading>
          <Choices options={lengthChoices(own)} value={length} onChange={setLength} />
          <Heading>Does it repeat?</Heading>
          <Choices options={REPEAT_CHOICES} value={every} onChange={setEvery} />
          {!!every && (
            <>
              <Heading>How many visits, with the first one</Heading>
              <Choices options={TIMES_CHOICES} value={times} onChange={setTimes} />
            </>
          )}
          <Field label="Where" value={place} onChangeText={setPlace} placeholder="Address or meeting link" />
          <Heading>Who is doing it</Heading>
          <Choices options={teamChoices(on.data?.team ?? [])} value={who} onChange={setWho} />
          <TalkField label="Notes" value={notes} onChangeText={setNotes} />
          <Problem text={problem} />
          <Button title={bookLabel(every, times)} onPress={book} busy={busy} disabled={!start} className="mt-4" />
        </>
      )}
      <PickContact open={picking} locationId={loc} onClose={() => setPicking(false)} onPick={(c) => { setPicked(c); setPicking(false) }} />
    </Screen>
  )
}

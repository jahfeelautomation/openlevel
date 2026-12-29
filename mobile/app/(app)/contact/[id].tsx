import { Contact as PhoneContact } from 'expo-contacts'
import * as Haptics from 'expo-haptics'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Pressable, View } from 'react-native'
import { TalkField } from '@/components/talk-field'
import { Text } from '@/components/text'
import { INK } from '@/lib/colors'

import { popUp } from '@/components/ask'
import { ContactAutomations } from '@/components/automation-people'
import { NextStepCard } from '@/components/cards'
import { ContactFields } from '@/components/contact-fields'
import { ContactSheet, type Contact } from '@/components/contact-form'
import { Recording } from '@/components/files'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import type { IconName } from '@/components/ui'
import { Button, Card, Choices, Empty, errorText, Field, Heading, Icon, GREEN, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { RecapCard } from '@/components/recap-card'
import { useSeen } from '@/components/use-seen'
import { type Member, type Task, TaskRow, TaskSheet, teamChoices } from '@/components/tasks'
import { api } from '@/lib/api'
import { callInApp } from '@/lib/this-phone'
import { ago } from '@/lib/format'
import { mergeWarning } from '@/lib/merge'
import { addressLinks, personName, phoneLabel } from '@/lib/people'
import { type Referral, referralName, sentLine } from '@/lib/referrals'
import { dueLine, nextForContact } from '@/lib/next-step'
import type { RecapSource } from '@/lib/recap'
import { findStates, stateId, stateLine } from '@/lib/states'
import { activity, type TimelineEvent } from '@/lib/timeline'
import { useSession } from '@/app/ctx'

interface Note {
  id: string
  body: string
  author: string | null
  pinned: boolean
  created_at: string
}

interface Loaded {
  contact: Contact
  timeline: TimelineEvent[]
  optOuts: { channel: 'sms' | 'email'; address: string }[]
  referrals: { by: Referral | null; sent: Referral[] }
  notes: Note[]
  tasks: Task[]
  team: Member[]
}

function Action({ icon, label, onPress, disabled, busy }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      className={`flex-1 min-h-[64px] rounded-xl bg-surface items-center justify-center active:opacity-70 ${disabled ? 'opacity-40' : ''}`}
    >
      {busy ? <ActivityIndicator color={GREEN} /> : <Icon name={icon} color={GREEN} />}
      <Text className="text-ink text-sm mt-1">{label}</Text>
    </Pressable>
  )
}

export default function ContactScreen() {
  const params = useLocalSearchParams<{ id: string; then?: string; already?: string }>()
  const id = params.id
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()

  const on = useLoad<Loaded>(async () => {
    const [main, notes, tasks, team] = await Promise.all([
      api.getContact(loc, id),
      api.get(loc, `/contacts/${id}/notes`),
      api.get(loc, `/contacts/${id}/tasks`),
      api.get(loc, '/team'),
    ])
    return {
      contact: main.contact,
      timeline: main.timeline,
      optOuts: main.opt_outs ?? [],
      referrals: main.referrals ?? { by: null, sent: [] },
      notes: notes.notes,
      tasks: tasks.tasks,
      team: team.team,
    }
  }, [loc, id])

  const [open, setOpen] = useState<null | 'edit' | 'call' | 'note' | 'task' | 'tag' | 'owner' | 'state' | 'more' | 'merge' | 'referral' | 'referrer'>(null)
  const [task, setTask] = useState<Task | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [shown, setShown] = useState(20)

  const contact = on.data?.contact
  useSeen('contact', loc, contact?.id)
  const links = addressLinks(contact ?? {})
  const first = contact ? personName(contact).split(' ')[0]! : ''

  // An old link to a contact that was merged away answers with the one that was kept.
  const keptId = contact && contact.id !== id ? contact.id : null
  useEffect(() => {
    if (keptId) router.replace(`/contact/${keptId}`)
  }, [keptId, router])

  const show = (sheet: typeof open) => {
    setProblem(null)
    setWords('')
    setOpen(sheet)
  }

  /** Runs one change, closes the sheet and reloads. A refusal stays on the sheet, or pops up without one. */
  const change = async (work: () => Promise<unknown>, quiet = false) => {
    setBusy(true)
    setProblem(null)
    try {
      await work()
      setOpen(null)
      on.reload()
    } catch (e) {
      if (quiet) popUp('That did not save', errorText(e))
      else setProblem(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const text = useCallback(async () => {
    setBusy(true)
    try {
      const { conversation } = await api.change(loc, 'POST', '/conversations/start', { contactId: id })
      router.push(`/conversation/${conversation.id}`)
    } catch (e) {
      popUp('Not from the business number', errorText(e), [
        { text: 'Close', style: 'cancel' },
        ...(links.text ? [{ text: 'Text from my own number', onPress: () => void Linking.openURL(links.text!) }] : []),
      ])
    } finally {
      setBusy(false)
    }
  }, [loc, id, links.text, router])

  // An alert's Call or Text button lands here with `then` set. It runs once.
  const ran = useRef(false)
  useEffect(() => {
    if (!contact || ran.current || !params.then) return
    ran.current = true
    router.setParams({ then: undefined })
    if (params.then === 'text') void text()
    if (params.then === 'call') setOpen('call')
    if (params.then === 'note') setOpen('note')
  }, [contact, params.then, router, text])

  const ringMe = () =>
    change(async () => {
      await api.change(loc, 'POST', '/calls', { contactId: id })
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      popUp('Your phone is about to ring', `Answer it and we connect you to ${first}. They see the business number.`)
    })

  const callHere = () =>
    change(() => callInApp({ locationId: loc, phone: contact!.phones?.[0], name: personName(contact!), contactId: id }))

  const saveToPhone = async () => {
    setOpen(null)
    try {
      await PhoneContact.presentCreateForm({
        givenName: contact!.name?.split(' ')[0] ?? '',
        familyName: contact!.name?.split(' ').slice(1).join(' ') ?? '',
        phones: (contact!.phones ?? []).map((number) => ({ label: 'mobile', number })),
        emails: (contact!.emails ?? []).map((address) => ({ label: 'work', address })),
      })
    } catch (e) {
      popUp('Could not open your contacts', errorText(e))
    }
  }

  const mergeFrom = (other: Contact) =>
    popUp('Merge these two?', mergeWarning(contact!, other), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Merge',
        style: 'destructive',
        onPress: () =>
          void change(async () => {
            await api.change(loc, 'POST', `/contacts/${id}/merge`, { fromId: other.id })
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
          }, true),
      },
    ])

  const archive = () =>
    popUp(`Archive ${personName(contact)}?`, 'They leave your list. You can bring them back from Archived.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Archive',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.change(loc, 'DELETE', `/contacts/${id}`)
            setOpen(null)
            router.back()
          } catch (e) {
            setProblem(errorText(e))
          }
        },
      },
    ])

  const data = on.data
  const owner = data?.team.find((member) => member.id === contact?.owner_id)
  const sentBy = data?.referrals.by
  const saveReferrer = (contactId: string | null) =>
    change(() => api.change(loc, 'PUT', `/contacts/${id}/referrer`, { contactId }), contactId !== null)
  const openContact = (contactId: string) => {
    setOpen(null)
    router.push(`/contact/${contactId}`)
  }
  const openTasks = data?.tasks.filter((t) => !t.completed_at) ?? []
  const next = nextForContact(data?.tasks ?? [])
  const rows = data ? activity(first, data.timeline, data.notes) : []

  /** Opens the task or note a recap line came from. */
  const openSource = (source: RecapSource) => {
    const itsTask = data?.tasks.find((t) => t.id === source.id)
    const itsNote = data?.notes.find((n) => n.id === source.id)
    if (itsTask) {
      setTask(itsTask)
      show('task')
    } else if (itsNote) {
      show('note')
      setNote(itsNote)
      setWords(itsNote.body)
    } else popUp('It is not here any more', 'It was changed or deleted after the recap was written. Update the recap to refresh it.')
  }

  return (
    <Screen
      title={contact ? personName(contact) : 'Contact'}
      on={on}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel="More" onPress={() => show('more')} className="w-11 h-11 items-center justify-center">
          <Icon name={icons.more} color={INK} />
        </Pressable>
      }
    >
      {data && contact && (
        <>
          {params.already && (
            <Card className="mb-4">
              <Text className="text-ink">{first} was already in your contacts, so no second contact was made.</Text>
            </Card>
          )}
          <NextStepCard
            label={next ? `Next action · ${dueLine(next, new Date())}` : 'Next action'}
            title={next?.title ?? 'No next action yet'}
            detail={next ? next.body?.trim() || 'No reason written on this task.' : 'Add a task and the one due soonest shows here.'}
            action={{ text: next ? 'View task' : 'Add a task', go: () => { setTask(next); show('task') } }}
          />
          <View className="flex-row gap-2 mb-4">
            <Action icon={icons.call} label="Call" onPress={() => show('call')} disabled={!links.call} />
            <Action icon={icons.message} label="Text" onPress={text} disabled={!links.text} busy={busy && !open} />
            <Action icon={icons.email} label="Email" onPress={() => void Linking.openURL(links.email!)} disabled={!links.email} />
            <Action icon={icons.calendar} label="Book" onPress={() => router.push(`/appointment/new?contactId=${id}`)} />
          </View>

          <RecapCard
            locationId={loc}
            contactId={id}
            changed={JSON.stringify([contact, data.tasks, data.notes, data.timeline.length])}
            onHere={openSource}
          />

          <View className="mt-2 mb-2 flex-row items-end justify-between">
            <Text className="text-ink text-xl font-bold" accessibilityRole="header">Customer activity</Text>
            <Text className="text-slate-500 text-sm">Newest first</Text>
          </View>
          {rows.length === 0 && <Empty text="Nothing has happened with this contact yet." />}
          {rows.slice(0, shown).map((row) => (
            <View key={row.id} className="mb-2 flex-row rounded-2xl border border-slate-200 bg-surface p-4">
              <View className="mr-3 h-9 w-9 items-center justify-center rounded-lg bg-slate-100"><Icon name={icons[row.icon]} size={18} color={INK} /></View>
              <View className="flex-1">
                <Text className="text-ink text-base font-bold">{row.title}</Text>
                {!!row.detail && <Text className="text-slate-600 text-sm mt-0.5" numberOfLines={4}>{row.detail}</Text>}
                <Text className="text-slate-500 text-sm mt-0.5">{[row.who, ago(row.at)].filter(Boolean).join(' · ')}</Text>
                {row.recordingOf && <Recording locationId={loc} callId={row.recordingOf} />}
              </View>
            </View>
          ))}
          {rows.length > shown && <Button title="Show more" tone="quiet" onPress={() => setShown(shown + 40)} className="mt-2" />}

          <Heading>Tasks</Heading>
          {openTasks.map((t) => (
            <TaskRow key={t.id} task={t} locationId={loc} team={data.team} onChanged={on.reload} onPress={() => { setTask(t); show('task') }} />
          ))}
          <Row title="Add a task" icon={icons.add} onPress={() => { setTask(null); show('task') }} />

          <Heading>Notes</Heading>
          {data.notes.map((n) => (
            <Row
              key={n.id}
              icon={icons.note}
              title={n.body}
              detail={[n.pinned && 'Pinned', n.author, ago(n.created_at)].filter(Boolean).join(' · ')}
              onPress={() => { show('note'); setNote(n); setWords(n.body) }}
            />
          ))}
          <Row title="Add a note" icon={icons.add} onPress={() => { show('note'); setNote(null) }} />

          <Heading>Contact details</Heading>
          <Card className="mb-4">
            {contact.phones?.map((phone) => <Text key={phone} selectable className="text-ink text-base py-1">{phoneLabel(phone)}</Text>)}
            {contact.emails?.map((email) => <Text key={email} selectable className="text-ink text-base py-1">{email}</Text>)}
            {!contact.phones?.length && !contact.emails?.length && <Text className="text-slate-500 text-base">No phone or email yet.</Text>}
            {!!contact.source && <Text className="text-slate-500 text-sm mt-2">Came from {contact.source}</Text>}
            {data.optOuts.map((o) => (
              <Text key={`${o.channel}${o.address}`} className="text-amber-700 text-sm mt-2">
                {o.channel === 'sms' ? 'Opted out of texts' : 'Opted out of marketing email'}: {o.channel === 'sms' ? phoneLabel(o.address) : o.address}
              </Text>
            ))}
            <Pressable accessibilityRole="button" onPress={() => show('edit')} className="min-h-[44px] justify-center">
              <Text className="text-brand-500 text-base">Edit</Text>
            </Pressable>
          </Card>
          <ContactFields locationId={loc} contactId={id} held={contact.custom_fields ?? {}} onSaved={on.reload} />

          <View className="flex-row flex-wrap gap-2 mb-4">
            {contact.tags?.map((tag) => (
              <Pressable
                key={tag}
                accessibilityRole="button"
                accessibilityLabel={`Remove tag ${tag}`}
                className="bg-slate-100 rounded-full px-4 min-h-[44px] justify-center"
                onPress={() =>
                  popUp(`Remove the tag "${tag}"?`, undefined, [
                    { text: 'Keep', style: 'cancel' },
                    { text: 'Remove', style: 'destructive', onPress: () => change(() => api.change(loc, 'DELETE', `/contacts/${id}/tags/${encodeURIComponent(tag)}`), true) },
                  ])
                }
              >
                <Text className="text-ink text-sm">{tag}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" onPress={() => show('tag')} className="border border-slate-300 rounded-full px-4 min-h-[44px] justify-center">
              <Text className="text-slate-600 text-sm">Add a tag</Text>
            </Pressable>
          </View>

          <Row title={owner ? `${owner.name} looks after ${first}` : `Nobody looks after ${first} yet`} icon={icons.person} onPress={() => show('owner')} />
          <ContactAutomations locationId={loc} contactId={id} first={first} archived={!!contact.archived_at} onChanged={on.reload} />
          <Row title={stateLine(contact.state)} detail="Sets the hours a text may reach them" icon={icons.place} onPress={() => show('state')} />
          <Row
            title={sentBy ? `${referralName(sentBy)} sent ${first}` : `Who sent ${first}?`}
            detail={sentLine(data.referrals.sent.length)}
            icon={icons.people}
            onPress={() => show(sentBy || data.referrals.sent.length ? 'referral' : 'referrer')}
          />

          <ContactSheet open={open === 'edit'} contact={contact} locationId={loc} onClose={() => setOpen(null)} onSaved={on.reload} />
          <TaskSheet open={open === 'task'} task={task} contactId={id} locationId={loc} team={data.team} onClose={() => setOpen(null)} onSaved={on.reload} />

          <Sheet open={open === 'call'} title={`Call ${first}`} onClose={() => setOpen(null)}>
            <Problem text={problem} />
            <Button title="Call in the app" onPress={callHere} busy={busy} />
            <Text className="text-slate-500 text-sm mt-2 mb-5">They see the business number.</Text>
            <Button title="Ring my phone and connect us" tone="quiet" onPress={ringMe} disabled={busy} />
            <Text className="text-slate-500 text-sm mt-2 mb-5">For a weak internet signal. They see the business number.</Text>
            <Button title="Call from my own number" tone="quiet" onPress={() => { setOpen(null); void Linking.openURL(links.call!) }} />
          </Sheet>

          <Sheet open={open === 'note'} title={note ? 'Note' : 'New note'} onClose={() => setOpen(null)}>
            <TalkField label="Note" value={words} onChangeText={setWords} autoFocus={!note} />
            <Problem text={problem} />
            <Button
              title="Save note"
              busy={busy}
              disabled={!words.trim()}
              onPress={() =>
                change(() =>
                  note
                    ? api.change(loc, 'PATCH', `/contacts/${id}/notes/${note.id}`, { body: words.trim() })
                    : api.change(loc, 'POST', `/contacts/${id}/notes`, { body: words.trim(), ...(operator?.name ? { author: operator.name } : {}) }),
                )
              }
            />
            {note && (
              <>
                <Button
                  title={note.pinned ? 'Unpin' : 'Pin to the top'}
                  tone="quiet"
                  className="mt-3"
                  disabled={busy}
                  onPress={() => change(() => api.change(loc, 'PATCH', `/contacts/${id}/notes/${note.id}`, { pinned: !note.pinned }))}
                />
                <Button
                  title="Delete note"
                  tone="danger"
                  className="mt-3"
                  disabled={busy}
                  onPress={() =>
                    popUp('Delete this note?', undefined, [
                      { text: 'Keep it', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => change(() => api.change(loc, 'DELETE', `/contacts/${id}/notes/${note.id}`)) },
                    ])
                  }
                />
              </>
            )}
          </Sheet>

          <Sheet open={open === 'tag'} title="Add a tag" onClose={() => setOpen(null)}>
            <Field label="Tag" value={words} onChangeText={setWords} autoFocus autoCapitalize="none" />
            <Problem text={problem} />
            <Button title="Add tag" busy={busy} disabled={!words.trim()} onPress={() => change(() => api.change(loc, 'POST', `/contacts/${id}/tags`, { tag: words.trim() }))} />
          </Sheet>

          <Sheet open={open === 'owner'} title={`Who looks after ${first}?`} onClose={() => setOpen(null)}>
            <Choices
              options={teamChoices(data.team)}
              value={contact.owner_id ?? ''}
              onChange={(ownerId) => change(() => api.change(loc, 'PUT', `/contacts/${id}/owner`, { ownerId: ownerId || null }))}
            />
            <Problem text={problem} />
          </Sheet>

          <Sheet open={open === 'state'} title={`Where does ${first} live?`} onClose={() => setOpen(null)}>
            <Problem text={problem} />
            <PickState value={stateId(contact.state)} onChange={(state) => change(() => api.change(loc, 'PUT', `/contacts/${id}/state`, { state }))} />
          </Sheet>

          <Sheet open={open === 'referral'} title="Referrals" onClose={() => setOpen(null)}>
            {sentBy && <Row title={referralName(sentBy)} detail={`Sent ${first}`} icon={icons.person} onPress={() => openContact(sentBy.id)} />}
            {data.referrals.sent.map((person) => (
              <Row key={person.id} title={referralName(person)} detail={`Sent by ${first}`} icon={icons.person} onPress={() => openContact(person.id)} />
            ))}
            <Problem text={problem} />
            <Button title={sentBy ? `Change who sent ${first}` : `Choose who sent ${first}`} tone="quiet" onPress={() => show('referrer')} className="mt-3" />
            {sentBy && <Button title={`Nobody sent ${first}`} tone="quiet" busy={busy} onPress={() => saveReferrer(null)} className="mt-3" />}
          </Sheet>

          <PickContact
            open={open === 'referrer'}
            title={`Who sent ${first}?`}
            locationId={loc}
            without={id}
            onClose={() => setOpen(null)}
            onPick={(person) => saveReferrer(person.id)}
          />

          <PickContact
            open={open === 'merge'}
            title={`Who is also ${first}?`}
            locationId={loc}
            mergeInto={id}
            onClose={() => setOpen(null)}
            onPick={mergeFrom}
          />

          <Sheet open={open === 'more'} title={personName(contact)} onClose={() => setOpen(null)}>
            <Problem text={problem} />
            <Button title="Save to my phone's contacts" tone="quiet" onPress={saveToPhone} />
            <Button title="Merge with another contact" tone="quiet" onPress={() => show('merge')} className="mt-3" />
            <Button title="Archive contact" tone="danger" onPress={archive} className="mt-3" />
          </Sheet>
        </>
      )}
    </Screen>
  )
}

/** Fifty states are too many to swipe through, so typing narrows the list. */
function PickState({ value, onChange }: { value: string; onChange: (state: string | null) => void }) {
  const [typed, setTyped] = useState('')
  return (
    <>
      <Field label="State" value={typed} onChangeText={setTyped} placeholder="Type a state" autoCorrect={false} />
      {!!value && !typed && <Row title="Not set" onPress={() => onChange(null)} />}
      {findStates(typed).map((s) => <Row key={s.id} title={s.label} ticked={s.id === value} onPress={() => onChange(s.id)} />)}
    </>
  )
}

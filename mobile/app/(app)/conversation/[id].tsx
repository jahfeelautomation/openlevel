import { File } from 'expo-file-system'
import * as Haptics from 'expo-haptics'
import * as ImagePicker from 'expo-image-picker'
import * as Notifications from 'expo-notifications'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, FlatList, Image, Pressable, TextInput, View } from 'react-native'
import { Text } from '@/components/text'
import { COLORS, INK, WHITE } from '@/lib/colors'

import { popUp } from '@/components/ask'
import { useSession } from '@/app/ctx'
import { type Attachment, TextedFile } from '@/components/files'
import { icons } from '@/components/icons'
import { Button, Choices, Icon, Problem, Row, Screen, Sheet, errorText, useLoad } from '@/components/ui'
import { useSeen } from '@/components/use-seen'
import { api } from '@/lib/api'
import { dayLabel, timeLabel } from '@/lib/format'
import { messageStatusLabel } from '@/lib/message-status'
import { personName, sendKey } from '@/lib/people'
import { type Photo, readyToSend, uploadedId } from '@/lib/photo'
import { setOpenConversation } from '@/lib/push'
import { channelLabel, isSocial, socialName } from '@/lib/social'

interface Message {
  id: string
  direction: 'inbound' | 'outbound'
  body: string
  author_type?: string
  attachments?: Attachment[] | null
  created_at: string
  status?: string | null
  needs_check?: boolean
  resolved_at?: string | null
}
interface Draft {
  id: string
  draft_text: string
}

/** How often an open conversation looks for new messages, for a phone with alerts switched off. */
const CHECK_EVERY_MS = 15_000

export default function ConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { location } = useSession()
  const router = useRouter()
  const loc = location?.id ?? ''

  const on = useLoad(async () => {
    const [thread, waiting] = await Promise.all([
      api.getConversation(loc, id),
      api.get(loc, `conversations/${id}/reply-drafts`),
    ])
    return { ...thread, drafts: waiting.drafts as Draft[] }
  }, [loc, id])
  const { reload } = on
  const conversation = on.data?.conversation
  const contact = conversation?.contact
  const draft: Draft | undefined = on.data?.drafts?.[0]
  useSeen('conversation', loc, conversation?.id)

  // While this is open its alerts stay quiet and the new message just appears.
  useFocusEffect(
    useCallback(() => {
      setOpenConversation(id)
      const arrived = Notifications.addNotificationReceivedListener((shown) => {
        if (shown.request.content.data?.id !== id) return
        void reload()
        api.seen({ locationId: loc, screen: 'conversation', id }).catch(() => {})
      })
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void reload()
      }, CHECK_EVERY_MS)
      return () => {
        setOpenConversation(null)
        arrived.remove()
        clearInterval(timer)
      }
    }, [loc, id, reload]),
  )

  const [text, setText] = useState('')
  const [photo, setPhoto] = useState<Photo | null>(null)
  const [draftOpen, setDraftOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [team, setTeam] = useState<{ id: string; label: string }[] | null>(null)
  const key = useRef(sendKey())

  // The AI's draft waits in the box, marked as a draft, until a person sends or drops it.
  useEffect(() => {
    if (draft && draftOpen !== draft.id && !text && !photo) {
      setDraftOpen(draft.id)
      setText(draft.draft_text)
    }
    if (!draft && draftOpen) setDraftOpen(null)
  }, [draft?.id])

  const run = async (name: string, work: () => Promise<unknown>) => {
    if (busy) return false
    setBusy(name)
    setProblem(null)
    try {
      await work()
      return true
    } catch (e) {
      setProblem(errorText(e))
      // No answer at all: keep the key, so trying again cannot send it twice.
      if (!(e instanceof TypeError)) key.current = sendKey()
      return false
    } finally {
      setBusy(null)
      void reload()
    }
  }

  const send = async () => {
    const body = text.trim()
    if (!readyToSend(body, photo)) return
    const sent = await run('send', async () => {
      if (draftOpen) return api.change(loc, 'POST', `conversations/${id}/reply-drafts/${draftOpen}/approve`, { text: body })
      const files = photo
        ? [await uploadedId(photo, async ({ uri, type }) => api.uploadPhoto(loc, id, type, await new File(uri).arrayBuffer()))]
        : undefined
      return api.sendMessage(loc, id, body, key.current, files)
    })
    if (!sent) return
    setText('')
    setPhoto(null)
    setDraftOpen(null)
    key.current = sendKey()
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  }

  const pickPhoto = async (from: 'camera' | 'library') => {
    setProblem(null)
    try {
      if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
        setProblem('OpenLevel may not use the camera. You can allow it in this phone\'s settings.')
        return
      }
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 }
      const picked =
        from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options)
      const image = picked.assets?.[0]
      if (image) setPhoto({ uri: image.uri, type: image.mimeType ?? 'image/jpeg' })
    } catch (e) {
      setProblem(errorText(e))
    }
  }

  const askPhoto = () =>
    popUp('Send a photo', undefined, [
      { text: 'Take a photo', onPress: () => void pickPhoto('camera') },
      { text: 'Choose a photo', onPress: () => void pickPhoto('library') },
      { text: 'Cancel', style: 'cancel' },
    ])

  const dropDraft = async () => {
    if (await run('drop', () => api.change(loc, 'POST', `conversations/${id}/reply-drafts/${draftOpen}/reject`))) {
      setText('')
      setDraftOpen(null)
    }
  }

  const writeDraft = () =>
    run('write', async () => {
      const made = await api.change(loc, 'POST', `conversations/${id}/draft`)
      setText(made.text)
      setDraftOpen(made.draft?.id ?? null)
    })

  const openMenu = async () => {
    setMenu(true)
    if (team) return
    try {
      const people = await api.get(loc, 'team')
      setTeam([
        { id: '', label: 'Nobody' },
        ...people.team.map((p: { id: string; name: string }) => ({ id: p.id, label: p.name })),
      ])
    } catch {
      setTeam([])
    }
  }

  const closed = conversation?.status === 'closed'
  const cannotSend =
    conversation && isSocial(conversation)
      ? `Reply in the ${channelLabel(conversation)} app. OpenLevel cannot send this yet.`
      : on.data?.textOptedOut
        ? 'This person texted STOP, so OpenLevel will not text them.'
        : null

  // Newest first, because the list is drawn from the bottom up.
  const messages: Message[] = [...(on.data?.messages ?? [])].reverse()

  return (
    <>
      <Screen
        title={(conversation && socialName(conversation)) || personName(contact)}
        on={on}
        scroll={false}
        right={
          <View className="flex-row">
            {contact?.phones?.[0] ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Call ${personName(contact)}`}
                className="w-12 h-12 items-center justify-center"
                onPress={() => router.push(`/contact/${contact.id}?then=call`)}
              >
                <Icon name={icons.call} color={INK} />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Conversation options"
              className="w-12 h-12 items-center justify-center"
              onPress={openMenu}
            >
              <Icon name={icons.more} color={INK} />
            </Pressable>
          </View>
        }
      >
        <FlatList
          className="flex-1"
          contentContainerStyle={{ padding: 16 }}
          inverted
          data={messages}
          keyExtractor={(m) => m.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item, index }) => {
            const before = messages[index + 1]
            const newDay = !before || dayLabel(before.created_at) !== dayLabel(item.created_at)
            return (
              <View>
                {newDay ? (
                  <Text className="text-slate-500 text-xs text-center my-3">{dayLabel(item.created_at)}</Text>
                ) : null}
                <Bubble
                  message={item}
                  loc={loc}
                  path={`conversations/${id}/messages/${item.id}/files`}
                  onSettle={(outcome) =>
                    run('settle', () =>
                      api.change(loc, 'POST', `conversations/${id}/messages/${item.id}/resolve`, { outcome }),
                    )
                  }
                />
              </View>
            )
          }}
        />

        <View className="px-4 pt-3 pb-2 border-t border-slate-200">
          <Problem text={problem} />
          {cannotSend ? (
            <Text className="text-slate-600 text-sm py-3 text-center">{cannotSend}</Text>
          ) : (
            <>
              {draftOpen ? (
                <View className="flex-row items-center mb-2">
                  <Icon name={icons.draft} size={18} />
                  <Text className="text-brand-500 text-sm flex-1 ml-2">AI draft. Check it, then send.</Text>
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-[44px] justify-center px-3"
                    disabled={!!busy}
                    onPress={dropDraft}
                  >
                    <Text className="text-slate-600 text-sm font-semibold">Drop it</Text>
                  </Pressable>
                </View>
              ) : null}
              {photo ? (
                <View className="flex-row items-center mb-2">
                  <Image source={{ uri: photo.uri }} className="w-20 h-20 rounded-xl" resizeMode="cover" accessibilityLabel="The photo you picked" />
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-[44px] justify-center px-4"
                    disabled={!!busy}
                    onPress={() => setPhoto(null)}
                  >
                    <Text className="text-slate-600 text-sm font-semibold">Remove photo</Text>
                  </Pressable>
                </View>
              ) : null}
              <View className="flex-row items-end">
                {conversation?.provider === 'twilio' && !draftOpen && !photo ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Add a photo"
                    className="w-12 h-12 items-center justify-center"
                    disabled={!!busy}
                    onPress={askPhoto}
                  >
                    <Icon name={icons.camera} />
                  </Pressable>
                ) : null}
                {!text && !photo ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Write a reply with AI"
                    className="w-12 h-12 items-center justify-center mr-1"
                    disabled={!!busy}
                    onPress={writeDraft}
                  >
                    <Icon name={icons.draft} color={busy === 'write' ? COLORS.slate[400] : undefined} />
                  </Pressable>
                ) : null}
                <TextInput
                  accessibilityLabel="Message"
                  className="flex-1 bg-surface text-ink rounded-2xl px-4 py-3 text-base font-sans min-h-[48px] max-h-40"
                  placeholder={busy === 'write' ? 'Writing a reply...' : 'Message'}
                  placeholderTextColor={COLORS.slate[400]}
                  multiline
                  value={text}
                  onChangeText={setText}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Send"
                  accessibilityState={{ disabled: !readyToSend(text, photo) || !!busy }}
                  className={`w-12 h-12 rounded-full items-center justify-center ml-2 ${readyToSend(text, photo) && !busy ? 'bg-brand-600' : 'bg-slate-100'}`}
                  disabled={!readyToSend(text, photo) || !!busy}
                  onPress={send}
                >
                  <Icon name={{ ios: 'paperplane.fill', android: 'send', web: 'send' }} size={20} color={readyToSend(text, photo) && !busy ? WHITE : COLORS.slate[400]} />
                </Pressable>
              </View>
            </>
          )}
        </View>
      </Screen>

      <Sheet open={menu} title="Conversation" onClose={() => setMenu(false)}>
        {contact ? (
          <Row
            title={`Open ${personName(contact)}`}
            icon={icons.person}
            onPress={() => {
              setMenu(false)
              router.push(`/contact/${contact.id}`)
            }}
          />
        ) : null}
        <Text className="text-slate-500 text-sm font-semibold mt-4 mb-2">Who is handling this</Text>
        {team?.length ? (
          <Choices
            options={team}
            value={conversation?.assignee ?? ''}
            onChange={(who) =>
              run('assign', () => api.change(loc, 'PUT', `conversations/${id}/assignee`, { operatorId: who || null }))
            }
          />
        ) : null}
        <Button
          title={closed ? 'Reopen conversation' : 'Close conversation'}
          tone="quiet"
          busy={busy === 'close'}
          onPress={async () => {
            const done = await run('close', () =>
              api.change(loc, 'POST', `conversations/${id}/${closed ? 'reopen' : 'close'}`),
            )
            setMenu(false)
            if (done && !closed && router.canGoBack()) router.back()
          }}
        />
      </Sheet>
    </>
  )
}

function Bubble({ message, loc, path, onSettle }: {
  message: Message
  loc: string
  path: string
  onSettle: (outcome: 'sent' | 'not_sent') => void
}) {
  const mine = message.direction === 'outbound'
  const status = messageStatusLabel(message)
  return (
    <View className={`mb-3 ${mine ? 'items-end' : 'items-start'}`}>
      <View
        className={`max-w-[80%] rounded-2xl px-4 py-3 ${mine ? 'bg-brand-600 rounded-br-none' : 'border border-slate-200 bg-surface rounded-bl-none'}`}
      >
        {message.body ? (
          <Text selectable className={`text-base ${mine ? 'text-white' : 'text-slate-900'}`}>
            {message.body}
          </Text>
        ) : null}
        {(message.attachments ?? []).map((file, n) => (
          <TextedFile key={n} locationId={loc} path={`${path}/${n}`} name={`${message.id}-${n}`} type={file.contentType} mine={mine} />
        ))}
      </View>
      <Text className="text-slate-500 text-xs mt-1 mx-1">
        {timeLabel(message.created_at)}
        {status ? <Text className="text-amber-700"> {status}</Text> : null}
      </Text>
      {status === 'Not confirmed' ? (
        <View className="flex-row mt-1">
          <Button title="It was sent" tone="quiet" className="mr-2" onPress={() => onSettle('sent')} />
          <Button title="It was not" tone="quiet" onPress={() => onSettle('not_sent')} />
        </View>
      ) : null}
    </View>
  )
}

import * as Haptics from 'expo-haptics'
import * as Crypto from 'expo-crypto'
import { useRef, useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View } from 'react-native'

import { useSession } from './ctx'
import { icons } from '@/components/icons'
import { Button, Card, Empty, errorText, LIME, Problem, Screen } from '@/components/ui'
import { api } from '@/lib/api'
import { chatHistory, type Proposal, type Turn } from '@/lib/assistant'

const STARTERS = ['Who is waiting on a reply?', 'What is on my calendar this week?', 'Which deals are open?']

export default function AssistantScreen() {
  const { location } = useSession()
  // A new business is a new chat: nothing said about one is sent along with another.
  return <Chat key={location?.id} loc={location?.id ?? ''} />
}

function Chat({ loc }: { loc: string }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<ScrollView>(null)

  const add = (turn: Omit<Turn, 'id'>) => {
    const id = Crypto.randomUUID()
    setTurns((now) => [...now, { id, ...turn }])
    return id
  }

  const ask = async (question: string) => {
    const message = question.trim()
    if (!message || busy) return
    setBusy(true)
    setError(null)
    setText('')
    const history = chatHistory(turns)
    const id = add({ role: 'operator', content: message })
    try {
      const answer = await api.change(loc, 'POST', 'assistant/messages', { history, message })
      add({ role: 'assistant', content: answer.reply, proposals: answer.proposals })
    } catch (e) {
      setTurns((now) => now.map((turn) => (turn.id === id ? { ...turn, failed: true } : turn)))
      setText(message)
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const settle = (turnId: string, proposalId: string) =>
    setTurns((now) =>
      now.map((turn) =>
        turn.id === turnId ? { ...turn, proposals: turn.proposals?.filter((p) => p.id !== proposalId) } : turn,
      ),
    )

  return (
    <KeyboardAvoidingView className="flex-1 bg-zinc-950" behavior="padding">
      <Screen
        title="Assistant"
        scroll={false}
        footer={
          <View className="flex-row items-end gap-2">
            <TextInput
              accessibilityLabel="Ask the assistant"
              placeholder="Ask about your business"
              placeholderTextColor="#a1a1aa"
              className="flex-1 bg-zinc-900 text-white rounded-2xl px-4 py-3 text-base min-h-[48px] max-h-32"
              multiline
              value={text}
              onChangeText={setText}
            />
            <Button title="Ask" onPress={() => ask(text)} busy={busy} disabled={!text.trim()} />
          </View>
        }
      >
        <ScrollView
          ref={list}
          className="flex-1"
          contentContainerStyle={{ padding: 16, flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        >
          {turns.length === 0 ? (
            <>
              <Empty icon={icons.draft} text="Ask about your contacts, deals or calendar. It can suggest changes, and nothing happens until you confirm." />
              {STARTERS.map((starter) => (
                <Pressable
                  key={starter}
                  accessibilityRole="button"
                  className="bg-zinc-900 rounded-2xl px-4 py-3 min-h-[48px] justify-center mb-2 active:bg-zinc-800"
                  onPress={() => ask(starter)}
                >
                  <Text className="text-white">{starter}</Text>
                </Pressable>
              ))}
            </>
          ) : null}
          {turns.map((turn) => (
            <View key={turn.id} className="mb-3">
              <View className={`max-w-[86%] rounded-2xl px-4 py-3 ${turn.role === 'operator' ? 'self-end bg-brand' : 'self-start bg-zinc-900'}`}>
                <Text selectable className="text-white text-base">{turn.content}</Text>
              </View>
              {turn.failed ? <Text className="self-end text-red-300 text-xs mt-1">Not sent</Text> : null}
              {turn.proposals?.map((proposal) => (
                <Suggestion
                  key={proposal.id}
                  loc={loc}
                  proposal={proposal}
                  onSkip={() => settle(turn.id, proposal.id)}
                  onDone={(message) => {
                    settle(turn.id, proposal.id)
                    add({ role: 'assistant', content: message })
                  }}
                />
              ))}
            </View>
          ))}
          {busy ? <ActivityIndicator accessibilityLabel="Thinking" color={LIME} style={{ alignSelf: 'flex-start', margin: 8 }} /> : null}
          {error ? <Problem text={error} /> : null}
        </ScrollView>
      </Screen>
    </KeyboardAvoidingView>
  )
}

function Suggestion({ loc, proposal, onSkip, onDone }: {
  loc: string
  proposal: Proposal
  onSkip: () => void
  onDone: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      const done = await api.change(loc, 'POST', 'assistant/confirm', { verb: proposal.verb, params: proposal.params })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      onDone(done.message)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <Card className="mt-2">
      <Text className="text-white text-base mb-3">{proposal.summary}</Text>
      {error ? <Problem text={error} /> : null}
      <View className="flex-row gap-2">
        <Button className="flex-1" title="Confirm" onPress={confirm} busy={busy} />
        <Button className="flex-1" title="Skip" tone="quiet" onPress={onSkip} disabled={busy} />
      </View>
    </Card>
  )
}

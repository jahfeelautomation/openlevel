import { useEffect, useState, useRef } from 'react'
import { View, Text, FlatList, TextInput, TouchableOpacity, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { SymbolView } from 'expo-symbols'
import { useSession } from '../../app/ctx'
import { api } from '../../lib/api'
import { messageStatusLabel } from '../../lib/message-status'
import { channelLabel, isSocial, socialName } from '../../lib/social'

export default function ConversationDetail() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { location } = useSession()
  
  const [conversation, setConversation] = useState<any>(null)
  const [messages, setMessages] = useState<any[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [replyBody, setReplyBody] = useState('')
  const [isSending, setIsSending] = useState(false)
  const flatListRef = useRef<FlatList>(null)

  const loadData = async () => {
    if (!location?.id || !id) return
    try {
      const data = await api.getConversation(location.id, id)
      setConversation(data.conversation)
      setMessages(data.messages || [])
    } catch (e) {
      console.warn('Failed to load conversation', e)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [location?.id, id])

  const handleSend = async () => {
    if (!replyBody.trim() || isSending || !location?.id || !id) return
    
    setIsSending(true)
    try {
      await api.sendMessage(location.id, id, replyBody)
      setReplyBody('')
      loadData()
    } catch (e) {
      console.warn('Failed to send message', e)
      // A refused message is saved as not sent. Reload so it shows.
      loadData()
    } finally {
      setIsSending(false)
    }
  }

  const renderMessage = ({ item }: { item: any }) => {
    const isOutbound = item.direction === 'outbound'
    const status = messageStatusLabel(item)
    return (
      <View className={`w-full mb-4 px-4 ${isOutbound ? 'items-end' : 'items-start'}`}>
        <View className={`max-w-[80%] rounded-2xl px-4 py-3 ${isOutbound ? 'bg-brand rounded-br-none' : 'bg-zinc-800 rounded-bl-none'}`}>
          <Text className="text-white text-base leading-5">{item.body}</Text>
        </View>
        <Text className="text-zinc-500 text-xs mt-1">
          {new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          {status ? <Text className="font-semibold text-amber-400"> · {status}</Text> : null}
        </Text>
      </View>
    )
  }

  const contactName = socialName(conversation) || conversation?.contact?.name || conversation?.contact?.phones?.[0] || 'Contact'

  return (
    <SafeAreaView className="flex-1 bg-zinc-950" edges={['top', 'bottom']}>
      <View className="px-4 py-3 flex-row items-center border-b border-zinc-800">
        <TouchableOpacity onPress={() => router.back()} className="mr-3">
          <SymbolView name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }} size={24} tintColor="#d5eca2" />
        </TouchableOpacity>
        <Text className="text-xl font-bold text-white flex-1">{contactName}</Text>
      </View>

      {isLoading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color="#d5eca2" />
        </View>
      ) : (
        <KeyboardAvoidingView 
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          className="flex-1"
        >
          <FlatList
            ref={flatListRef}
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderMessage}
            className="flex-1 pt-4"
            contentContainerStyle={{ paddingBottom: 16 }}
            onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: true })}
          />
          
          {isSocial(conversation) ? (
            <Text className="p-4 border-t border-zinc-800 text-zinc-400 text-sm">
              Reply in the {channelLabel(conversation)} app. OpenLevel cannot send this yet.
            </Text>
          ) : (
            <View className="p-4 border-t border-zinc-800 flex-row items-end">
              <TextInput
                className="flex-1 bg-zinc-900 border border-zinc-800 rounded-2xl px-4 py-3 text-white text-base max-h-32"
                placeholder="Type a message..."
                placeholderTextColor="#52525b"
                multiline
                value={replyBody}
                onChangeText={setReplyBody}
              />
              <TouchableOpacity 
                className={`ml-3 w-12 h-12 rounded-full items-center justify-center ${replyBody.trim() ? 'bg-brand' : 'bg-zinc-800'}`}
                onPress={handleSend}
                disabled={!replyBody.trim() || isSending}
              >
                {isSending ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <SymbolView name={{ ios: 'paperplane.fill', android: 'send', web: 'send' }} size={20} tintColor={replyBody.trim() ? "white" : "#52525b"} />
                )}
              </TouchableOpacity>
            </View>
          )}
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  )
}

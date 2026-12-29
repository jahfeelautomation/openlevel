import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Modal, Pressable, View } from 'react-native'
import { Text } from '@/components/text'

import { icons } from '@/components/icons'
import { Icon, GREEN } from '@/components/ui'
import { useAppLock } from '@/lib/lock-context'
import { getFile } from '@/lib/shared-files'

export interface Attachment {
  url?: string
  contentType?: string | null
}

/** One file a customer texted. A picture opens full screen; anything else says what it is. */
export function TextedFile({ locationId, path, name, type, mine }: { locationId: string; path: string; name: string; type?: string | null; mine?: boolean }) {
  const words = `text-sm italic ${mine ? 'text-white' : 'text-ink'}`
  const picture = !type || type.startsWith('image/')
  const [uri, setUri] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const { locked } = useAppLock()
  const [open, setOpen] = useState(false)
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (!picture) return
    let here = true
    getFile(locationId, path, name).then(
      (found) => here && setUri(found),
      () => here && setFailed(true),
    )
    return () => {
      here = false
    }
  }, [locationId, path, name, picture, tries])

  if (!picture) return <Text className={words}>Sent a file ({type}). Open the inbox on a computer to save it.</Text>
  if (failed) {
    return (
      <Pressable
        accessibilityRole="button"
        className="min-h-[44px] justify-center"
        onPress={() => {
          setFailed(false)
          setTries((n) => n + 1)
        }}>
        <Text className={words}>This picture did not load. Tap to try again.</Text>
      </Pressable>
    )
  }
  if (!uri) {
    return (
      <View className="w-56 h-40 items-center justify-center">
        <ActivityIndicator color={GREEN} />
      </View>
    )
  }
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel="Picture. Opens full screen." onPress={() => setOpen(true)}>
        <Image source={{ uri }} className="w-56 h-56 rounded-xl" resizeMode="cover" onError={() => setFailed(true)} />
      </Pressable>
      <Modal visible={open && !locked} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close picture" className="flex-1 bg-black" onPress={() => setOpen(false)}>
          <Image source={{ uri }} className="flex-1" resizeMode="contain" />
        </Pressable>
      </Modal>
    </>
  )
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** Plays a voicemail or a call recording. Nothing is fetched until it is tapped. */
export function Recording({ locationId, callId }: { locationId: string; callId: string }) {
  const player = useAudioPlayer(null)
  const status = useAudioPlayerStatus(player)
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')

  async function press() {
    if (state === 'loading') return
    if (state === 'ready') {
      if (status.playing) return player.pause()
      if (status.didJustFinish || status.currentTime >= status.duration) await player.seekTo(0)
      return player.play()
    }
    setState('loading')
    try {
      const uri = await getFile(locationId, `calls/${callId}/recording`, `${callId}.mp3`)
      // Voicemails should be heard even with the phone on silent.
      await setAudioModeAsync({ playsInSilentMode: true })
      player.replace({ uri })
      player.play()
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  const words =
    state === 'failed'
      ? 'Could not load it. Tap to try again.'
      : state === 'loading'
        ? 'Loading…'
        : state === 'ready'
          ? `${clock(status.currentTime)} of ${clock(status.duration)}`
          : 'Play recording'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={status.playing ? 'Pause recording' : words}
      onPress={press}
      className="flex-row items-center min-h-[44px] self-start rounded-full bg-slate-100 px-4 mt-2">
      {state === 'loading' ? (
        <ActivityIndicator color={GREEN} />
      ) : (
        <Icon name={status.playing ? icons.pause : icons.play} size={18} color={GREEN} />
      )}
      <Text className="text-ink text-sm ml-2">{words}</Text>
    </Pressable>
  )
}

import * as LocalAuthentication from 'expo-local-authentication'
import { type PropsWithChildren, useCallback, useEffect, useRef, useState } from 'react'
import { AppState, BackHandler, Modal, Platform, View } from 'react-native'
import { Text } from '@/components/text'
import { useSession } from '@/app/ctx'
import { recall, remember } from '@/lib/api'
import { needsUnlock, noLockReason } from '@/lib/lock'
import { LockContext } from '@/lib/lock-context'
import { popUps } from './ask'
import { icons } from './icons'
import { Button, Icon, LIME } from './ui'

const ask = (promptMessage: string) => LocalAuthentication.authenticateAsync({ promptMessage })

/** Covers the app until the phone's owner proves it is them, when the lock is turned on in More. */
export function AppLock({ children }: PropsWithChildren) {
  const { session, isLoading, signOut } = useSession()
  const [on, setOnState] = useState<boolean | null>(Platform.OS === 'web' ? false : null)
  const [locked, setLocked] = useState(false)
  const [hidden, setHidden] = useState(false)
  const leftAt = useRef<number | null>(null)
  const asking = useRef(false)

  useEffect(() => {
    if (Platform.OS === 'web') return
    recall('lock')
      .catch(() => null)
      .then((saved) => {
        setLocked(needsUnlock({ on: saved === 'on', leftAt: null, now: Date.now() }))
        setOnState(saved === 'on')
      })
  }, [])

  const unlock = useCallback(async () => {
    if (asking.current) return
    asking.current = true
    try {
      if ((await ask('Open OpenLevel')).success) setLocked(false)
    } finally {
      asking.current = false
    }
  }, [])

  useEffect(() => {
    if (!on) return
    const watch = AppState.addEventListener('change', (state) => {
      setHidden(state !== 'active')
      if (state === 'background') leftAt.current = Date.now()
      if (state === 'active' && leftAt.current !== null) {
        if (needsUnlock({ on: true, leftAt: leftAt.current, now: Date.now() })) setLocked(true)
        leftAt.current = null
      }
    })
    return () => watch.remove()
  }, [on])

  // Signing in is proof enough, so the lock does not ask again straight after it.
  useEffect(() => {
    if (!isLoading && !session) setLocked(false)
  }, [isLoading, session])

  const covered = !!session && (on === null || locked)

  useEffect(() => {
    if (!session) popUps.forget()
    popUps.setLocked(covered)
  }, [session, covered])

  useEffect(() => {
    if (covered && locked) void unlock()
  }, [covered, locked, unlock])

  const setOn = async (next: boolean) => {
    if (next) {
      const reason = noLockReason(await LocalAuthentication.getEnrolledLevelAsync())
      if (reason) return reason
    }
    const result = await ask(next ? 'Turn on the app lock' : 'Turn off the app lock')
    if (!result.success) return 'The app lock was not changed.'
    await remember('lock', next ? 'on' : 'off')
    setOnState(next)
    return null
  }

  const panel = (
    <>
      <Icon name={icons.lock} color={LIME} size={44} />
      {locked && (
        <View className="w-full">
          <Text className="text-white text-xl font-bold text-center mt-4 mb-8">OpenLevel is locked</Text>
          <Button title="Unlock" onPress={() => void unlock()} />
          <Button title="Sign out" tone="quiet" className="mt-3" onPress={() => void signOut()} />
        </View>
      )}
    </>
  )

  return (
    <LockContext.Provider value={{ locked: covered, on: !!on, setOn }}>
      <View
        className="flex-1"
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {(covered || (hidden && !!on && !!session)) && (
        <View className="absolute inset-0 bg-zinc-950 items-center justify-center px-8" accessibilityViewIsModal>
          {panel}
        </View>
      )}
      {/* On Android a window of its own: above any pop-up left open, and it takes the keyboard,
          so keys cannot press what is behind it. */}
      <Modal
        visible={Platform.OS === 'android' && covered && locked}
        animationType="none"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => BackHandler.exitApp()}>
        <View className="flex-1 bg-zinc-950 items-center justify-center px-8">{panel}</View>
      </Modal>
    </LockContext.Provider>
  )
}

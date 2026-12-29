import { useNavigation, useRouter } from 'expo-router'
import { usePreventRemove } from 'expo-router/react-navigation'
import { useEffect, useState } from 'react'
import { popUp } from './ask'

/** Asks before leaving a screen with changes that are not saved. Returns a way to go back without asking, for after a save or a delete. */
export function useKeepChanges(unsaved: boolean) {
  const navigation = useNavigation()
  const router = useRouter()
  const [done, setDone] = useState(false)
  usePreventRemove(unsaved && !done, ({ data }) =>
    popUp('Leave without saving?', 'Your changes on this screen will be lost.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ]),
  )
  useEffect(() => {
    if (done) router.back()
  }, [done, router])
  return () => setDone(true)
}

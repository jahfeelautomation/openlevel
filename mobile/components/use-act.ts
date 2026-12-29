import * as Haptics from 'expo-haptics'
import { useRef, useState } from 'react'
import { errorText } from './ui'

/** Runs one change at a time and keeps what went wrong. A second tap while it runs does nothing. */
export function useAct() {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const act = async (work: () => Promise<unknown>) => {
    if (running.current) return false
    running.current = true
    setBusy(true)
    setProblem(null)
    try {
      await work()
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      return true
    } catch (e) {
      setProblem(errorText(e))
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, problem, act, clear: () => setProblem(null) }
}

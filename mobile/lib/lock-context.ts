import { createContext, useContext } from 'react'

export interface AppLock {
  /** True while the lock screen covers the app. Pop-up sheets hide, or they would sit on top of it. */
  locked: boolean
  on: boolean
  /** Asks for Face ID, a fingerprint or the phone's code first. Gives back what went wrong, if anything. */
  setOn: (on: boolean) => Promise<string | null>
}

export const LockContext = createContext<AppLock>({ locked: false, on: false, setOn: async () => null })
export const useAppLock = () => useContext(LockContext)

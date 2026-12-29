import { useContext, createContext, type PropsWithChildren, useState, useEffect, useRef } from 'react'
import { api, getSavedLocationId, getToken, removeSavedLocationId, saveLocationId, setSignedOutHandler } from '../lib/api'
import { signInWithGoogle } from '../lib/google'
import { finishButtons, forgetAlerts, registerForPushNotificationsAsync } from '../lib/push'
import { forgetFiles } from '../lib/shared-files'
import { showOnHomeScreen } from '@/lib/home-widget'
import { stopCalls } from '@/lib/this-phone'

interface AuthContextType {
  signIn: (email: string, password: string) => Promise<void>
  /** False when the person closed Google's page. */
  signInGoogle: () => Promise<boolean>
  signOut: () => void
  session: string | null
  isLoading: boolean
  operator: any | null
  location: any | null
  locations: any[]
  selectLocation: (id: string) => void
}

const AuthContext = createContext<AuthContextType>({
  signIn: async () => {},
  signInGoogle: async () => false,
  signOut: () => null,
  session: null,
  isLoading: true,
  operator: null,
  location: null,
  locations: [],
  selectLocation: () => {},
})

export function useSession() {
  const value = useContext(AuthContext)
  if (process.env.NODE_ENV !== 'production') {
    if (!value) {
      throw new Error('useSession must be wrapped in a <SessionProvider />')
    }
  }
  return value
}

/** Turns alerts on for this phone. Never stops anyone from using the app. */
async function startAlerts() {
  try {
    await finishButtons()
    const pushToken = await registerForPushNotificationsAsync()
    if (pushToken) await api.registerPushToken(pushToken)
  } catch (e) {
    console.warn('Push registration failed', e)
  }
}

export function SessionProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<string | null>(null)
  const [operator, setOperator] = useState<any | null>(null)
  const [location, setLocation] = useState<any | null>(null)
  const [locations, setLocations] = useState<any[]>([])
  const [isLoading, setIsLoading] = useState(true)
  // Signing out finishes in the background. Signing in waits for it, so it never clears the new sign-in.
  const leaving = useRef<Promise<unknown>>(Promise.resolve())

  // Open the business used last time, or the first one.
  const applyLocations = async (list: any[] = []) => {
    const savedId = await getSavedLocationId().catch(() => null)
    setLocations(list)
    setLocation(list.find((item) => item.id === savedId) ?? list[0] ?? null)
  }

  const clearSession = () => {
    setSession(null)
    showOnHomeScreen(null)
    setOperator(null)
    setLocation(null)
    setLocations([])
  }

  const openSession = async (data: { operator: any; token: string }) => {
    const locRes = await api.getLocations()
    await applyLocations(locRes.locations)
    setOperator(data.operator)
    setSession(data.token)
    void startAlerts()
  }

  useEffect(() => {
    setSignedOutHandler(clearSession)
    async function loadSession() {
      try {
        const token = await getToken()
        if (token) {
          const [meRes, locRes] = await Promise.all([
            api.getMe(),
            api.getLocations()
          ])
          await applyLocations(locRes.locations)
          setOperator(meRes.operator)
          setSession(token)
          void startAlerts()
        }
      } catch (e) {
        // Token invalid or network error
      } finally {
        setIsLoading(false)
      }
    }
    loadSession()
  }, [])

  return (
    <AuthContext.Provider
      value={{
        signIn: async (email, password) => {
          await leaving.current
          await openSession(await api.login(email, password))
        },
        signInGoogle: async () => {
          await leaving.current
          const data = await signInWithGoogle()
          if (!data) return false
          await openSession(data)
          return true
        },
        signOut: () => {
          clearSession()
          forgetAlerts().catch(() => {})
          forgetFiles()
          removeSavedLocationId().catch(() => {})
          // Taking this phone off the calls list needs the sign-in, so that goes last.
          leaving.current = stopCalls().catch(() => {}).then(() => api.logout()).catch(() => {})
        },
        session,
        isLoading,
        operator,
        location,
        locations,
        selectLocation: (id) => {
          const next = locations.find((item) => item.id === id)
          if (!next) return
          setLocation(next)
          saveLocationId(id).catch(() => {})
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}


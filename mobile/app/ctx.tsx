import { useContext, createContext, type PropsWithChildren, useState, useEffect } from 'react'
import { api, getSavedLocationId, getToken, removeSavedLocationId, saveLocationId } from '../lib/api'
import { registerForPushNotificationsAsync } from '../lib/push'

interface AuthContextType {
  signIn: (email: string, password: string) => Promise<void>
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

export function SessionProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<string | null>(null)
  const [operator, setOperator] = useState<any | null>(null)
  const [location, setLocation] = useState<any | null>(null)
  const [locations, setLocations] = useState<any[]>([])
  const [isLoading, setIsLoading] = useState(true)

  // Open the business used last time, or the first one.
  const applyLocations = async (list: any[] = []) => {
    const savedId = await getSavedLocationId().catch(() => null)
    setLocations(list)
    setLocation(list.find((item) => item.id === savedId) ?? list[0] ?? null)
  }

  useEffect(() => {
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
          try {
            const pushToken = await registerForPushNotificationsAsync()
            if (pushToken) await api.registerPushToken(pushToken)
          } catch (e) {
            console.warn('Push registration failed', e)
          }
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
          const data = await api.login(email, password)
          const locRes = await api.getLocations()
          await applyLocations(locRes.locations)
          setOperator(data.operator)
          setSession(data.token)
          try {
            const pushToken = await registerForPushNotificationsAsync()
            if (pushToken) await api.registerPushToken(pushToken)
          } catch (e) {
            console.warn('Push registration failed', e)
          }
        },
        signOut: () => {
          setSession(null)
          setOperator(null)
          setLocation(null)
          setLocations([])
          removeSavedLocationId().catch(() => {})
          api.logout().catch(() => {})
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


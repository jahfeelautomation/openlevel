import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

// The live OpenLevel server. For local work set EXPO_PUBLIC_API_URL, for example
// http://localhost:8790 (or http://10.0.2.2:8790 on the Android emulator).
const BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL || 'https://openlevel.jahfeelautomation.com'
).replace(/\/+$/, '')

const TOKEN_KEY = 'ol_session_token'

const LOCATION_KEY = 'ol_location_id'

// Secure storage only exists on a phone. The browser preview keeps values in memory.
const memory = new Map<string, string>()
const store =
  Platform.OS === 'web'
    ? {
        get: async (key: string) => memory.get(key) ?? null,
        set: async (key: string, value: string) => void memory.set(key, value),
        remove: async (key: string) => void memory.delete(key),
      }
    : {
        get: (key: string) => SecureStore.getItemAsync(key),
        set: (key: string, value: string) => SecureStore.setItemAsync(key, value),
        remove: (key: string) => SecureStore.deleteItemAsync(key),
      }

export const getToken = () => store.get(TOKEN_KEY)
export const setToken = (token: string) => store.set(TOKEN_KEY, token)
export const removeToken = () => store.remove(TOKEN_KEY)
export const getSavedLocationId = () => store.get(LOCATION_KEY)
export const saveLocationId = (id: string) => store.set(LOCATION_KEY, id)
export const removeSavedLocationId = () => store.remove(LOCATION_KEY)

async function apiFetch(endpoint: string, options: RequestInit = {}) {
  const token = await getToken()
  const headers = new Headers(options.headers)

  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  if (!headers.has('Content-Type') && options.method !== 'GET') {
    headers.set('Content-Type', 'application/json')
  }

  const response = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers,
  })

  if (!response.ok) {
    let errorMsg = 'An error occurred'
    try {
      const data = await response.json()
      errorMsg = data.error || errorMsg
    } catch {}
    throw new Error(errorMsg)
  }

  return response.json()
}

/**
 * The server sends a contact_id, not the contact. Fill in `contact` so screens can show a name.
 * A failed lookup leaves the contact empty; it never hides the row.
 */
async function withContacts(locationId: string, rows: any[] = []) {
  const ids = [...new Set(rows.map((row) => row.contact_id).filter(Boolean))] as string[]
  if (ids.length === 0) return rows
  const found = new Map<string, any>()
  try {
    const { contacts = [] } = await apiFetch(`/api/loc/${locationId}/contacts`)
    for (const contact of contacts) found.set(contact.id, contact)
  } catch {}
  // The list leaves out archived contacts and may be cut short.
  await Promise.all(
    ids
      .filter((id) => !found.has(id))
      .map(async (id) => {
        try {
          found.set(id, (await apiFetch(`/api/loc/${locationId}/contacts/${id}`)).contact)
        } catch {}
      }),
  )
  return rows.map((row) => ({ ...row, contact: found.get(row.contact_id) ?? null }))
}

export const api = {
  login: async (email: string, password: string) => {
    const data = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    if (data.token) {
      await setToken(data.token)
    }
    return data
  },

  logout: async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' })
    } catch (err) {}
    await removeToken()
  },

  getMe: async () => {
    return apiFetch('/api/auth/me')
  },

  getLocations: async () => {
    return apiFetch('/api/locations')
  },
  
  registerPushToken: async (token: string) => {
    return apiFetch('/api/push-tokens', {
      method: 'POST',
      body: JSON.stringify({
        token,
        platform: Platform.OS,
      }),
    })
  },

  getConversations: async (locationId: string) => {
    const data = await apiFetch(`/api/loc/${locationId}/conversations`)
    return { ...data, conversations: await withContacts(locationId, data.conversations) }
  },

  getConversation: async (locationId: string, conversationId: string) => {
    const data = await apiFetch(`/api/loc/${locationId}/conversations/${conversationId}`)
    const [conversation] = await withContacts(locationId, [data.conversation])
    return { ...data, conversation }
  },

  sendMessage: async (locationId: string, conversationId: string, body: string) => {
    return apiFetch(`/api/loc/${locationId}/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    })
  },

  getContacts: async (locationId: string) => {
    return apiFetch(`/api/loc/${locationId}/contacts`)
  },

  getContact: async (locationId: string, contactId: string) => {
    return apiFetch(`/api/loc/${locationId}/contacts/${contactId}`)
  },

  getCalendars: async (locationId: string) => {
    return apiFetch(`/api/loc/${locationId}/calendars`)
  },

  getAppointments: async (locationId: string, from?: string, to?: string) => {
    let url = `/api/loc/${locationId}/calendars/appointments`
    if (from || to) {
      const params = new URLSearchParams()
      if (from) params.append('from', from)
      if (to) params.append('to', to)
      url += `?${params.toString()}`
    }
    const data = await apiFetch(url)
    return { ...data, appointments: await withContacts(locationId, data.appointments) }
  },

  getPipelines: async (locationId: string) => {
    return apiFetch(`/api/loc/${locationId}/opportunities/pipelines`)
  },

  getOpportunities: async (locationId: string, pipelineId: string) => {
    const data = await apiFetch(`/api/loc/${locationId}/opportunities?pipelineId=${pipelineId}`)
    return { ...data, opportunities: await withContacts(locationId, data.opportunities) }
  },

  getReviews: async (locationId: string) => {
    return apiFetch(`/api/loc/${locationId}/reviews`)
  },
}

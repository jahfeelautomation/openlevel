import { locPath } from './loc-path'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import { refusal } from './refusal'

// The live OpenLevel server. For local work set EXPO_PUBLIC_API_URL, for example
// http://localhost:8790 (or http://10.0.2.2:8790 on the Android emulator).
export const BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL || 'https://openlevel.jahfeelautomation.com'
).replace(/\/+$/, '')

const TOKEN_KEY = 'ol_session_token'
const REFRESH_KEY = 'ol_refresh_token'

const LOCATION_KEY = 'ol_location_id'
const PUSH_KEY = 'ol_push_token'
const OUTBOX_KEY = 'ol_outbox'

// Secure storage only exists on a phone. The browser preview keeps values in memory.
const memory = new Map<string, string>()
// Alert buttons work from the lock screen, so the sign-in must be readable while locked.
const readable = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }
const store =
  Platform.OS === 'web'
    ? {
        get: async (key: string) => memory.get(key) ?? null,
        set: async (key: string, value: string) => void memory.set(key, value),
        remove: async (key: string) => void memory.delete(key),
      }
    : {
        get: (key: string) => SecureStore.getItemAsync(key, readable),
        set: (key: string, value: string) => SecureStore.setItemAsync(key, value, readable),
        remove: (key: string) => SecureStore.deleteItemAsync(key, readable),
      }

export const getToken = () => store.get(TOKEN_KEY)
export const setToken = (token: string) => store.set(TOKEN_KEY, token)
export const removeToken = () => store.remove(TOKEN_KEY)
export const getSavedLocationId = () => store.get(LOCATION_KEY)
export const saveLocationId = (id: string) => store.set(LOCATION_KEY, id)
export const removeSavedLocationId = () => store.remove(LOCATION_KEY)

export const loadOutbox = () => store.get(OUTBOX_KEY)
export const saveOutbox = (text: string) => store.set(OUTBOX_KEY, text)

/** Small things this phone remembers, such as the last searches. */
export const recall = (key: string) => store.get(`ol_${key}`)
export const remember = (key: string, text: string) => store.set(`ol_${key}`, text)

/** Saves both tokens from a sign-in or a refresh. */
export async function saveTokens(data: { token?: string; refreshToken?: string }) {
  if (data.refreshToken) await store.set(REFRESH_KEY, data.refreshToken)
  if (data.token) await setToken(data.token)
}

let onSignedOut: () => void = () => {}
/** Called when the server says this phone is signed out for good. */
export const setSignedOutHandler = (handler: () => void) => {
  onSignedOut = handler
}

// Sessions last 8 hours. The refresh token gets a new one without asking the person to
// sign in again. Each refresh token works once, so only one refresh may run at a time.
let refreshing: Promise<boolean> | null = null
function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const refreshToken = await store.get(REFRESH_KEY)
    if (!refreshToken) return false
    const response = await fetch(`${BASE_URL}/api/auth/mobile/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (response.status === 401) {
      await Promise.all([store.remove(REFRESH_KEY), removeToken()])
      return false
    }
    // Any other failure keeps the sign-in, so a weak signal never signs anyone out.
    if (!response.ok) throw new Error('Could not reach OpenLevel. Try again.')
    await saveTokens(await response.json())
    return true
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

async function apiFetch(endpoint: string, options: RequestInit = {}, retried = false): Promise<any> {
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

  if (response.status === 401 && token && !retried) {
    // Another request may have refreshed already.
    if ((await getToken()) !== token || (await refreshSession())) return apiFetch(endpoint, options, true)
    onSignedOut()
  }

  if (!response.ok) throw refusal(response.status, await response.json().catch(() => null))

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
      body: JSON.stringify({ email, password, client: 'app' }),
    })
    await saveTokens(data)
    return data
  },

  /** Any request, for the alert buttons. */
  send: (request: { method: string; path: string; body?: unknown }) =>
    apiFetch(request.path, { method: request.method, body: JSON.stringify(request.body ?? {}) }),

  logout: async () => {
    // First, while still signed in: the next person on this phone must not get these alerts.
    try {
      const token = await store.get(PUSH_KEY)
      if (token) await apiFetch('/api/push-tokens/remove', { method: 'POST', body: JSON.stringify({ token }) })
    } catch (err) {}
    await Promise.all([store.remove(PUSH_KEY), store.remove(OUTBOX_KEY)])
    try {
      const refreshToken = await store.get(REFRESH_KEY)
      if (refreshToken) {
        await fetch(`${BASE_URL}/api/oauth/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `token=${encodeURIComponent(refreshToken)}`,
        })
      }
    } catch (err) {}
    await Promise.all([store.remove(REFRESH_KEY), removeToken()])
  },

  getMe: async () => {
    return apiFetch('/api/auth/me')
  },

  getLocations: async () => {
    return apiFetch('/api/locations')
  },
  
  registerPushToken: async (token: string) => {
    await store.set(PUSH_KEY, token)
    return apiFetch('/api/push-tokens', {
      method: 'POST',
      body: JSON.stringify({
        token,
        platform: Platform.OS, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    })
  },

  getPushToken: () => store.get(PUSH_KEY),

  getAlerts: (before?: string) =>
    apiFetch(`/api/notifications?limit=30${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  readAlerts: (ids?: string[]) =>
    apiFetch('/api/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }),
  /** Marks my alerts about one thing read, because I am looking at it. */
  seen: (about: { locationId: string; screen: string; id: string }) =>
    apiFetch('/api/notifications/read', { method: 'POST', body: JSON.stringify({ about }) }),
  clearAlerts: (ids?: string[]) =>
    apiFetch('/api/notifications/clear', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }),
  getAlertSettings: () => apiFetch('/api/notifications/settings'),
  saveAlertSettings: (settings: unknown) =>
    apiFetch('/api/notifications/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  testAlert: (token?: string | null) =>
    apiFetch('/api/notifications/test', { method: 'POST', body: JSON.stringify(token ? { token } : {}) }),

  getConversations: async (locationId: string) => {
    const data = await apiFetch(`/api/loc/${locationId}/conversations`)
    return { ...data, conversations: await withContacts(locationId, data.conversations) }
  },

  getConversation: async (locationId: string, conversationId: string) => {
    const data = await apiFetch(`/api/loc/${locationId}/conversations/${conversationId}`)
    const [conversation] = await withContacts(locationId, [data.conversation])
    return { ...data, conversation }
  },

  /** Every deal in the business, across all its pipelines. */
  getDeals: async (locationId: string): Promise<any[]> => {
    const { pipelines } = await api.getPipelines(locationId)
    const lists = await Promise.all(pipelines.map((p: { id: string }) => api.getOpportunities(locationId, p.id)))
    return lists.flatMap((list) => list.opportunities)
  },

  /** Any read under one business, for example `get(loc, 'tasks')`. */
  get: (locationId: string, path: string) => apiFetch(locPath(locationId, path)),
  /** Any change under one business. */
  change: (locationId: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: unknown = {}) =>
    apiFetch(locPath(locationId, path), { method, body: JSON.stringify(body) }),

  /** Hands OpenLevel a photo to text. Answers with its id, for `sendMessage`. */
  uploadPhoto: async (locationId: string, conversationId: string, type: string, data: ArrayBuffer): Promise<string> => {
    const { file } = await apiFetch(locPath(locationId, `conversations/${conversationId}/files`), {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: data,
    })
    return file.id
  },

  /** Reads a photo of a business card. Nothing is saved: the person checks it first. */
  readCard: async (locationId: string, photo: ArrayBuffer): Promise<{ name: string; phone: string; email: string; note: string }> =>
    (await apiFetch(locPath(locationId, 'contacts/card'), { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: photo })).card,

  sendMessage: async (locationId: string, conversationId: string, body: string, sendKey?: string, files?: string[]) => {
    return apiFetch(`/api/loc/${locationId}/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body, sendKey, files }),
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

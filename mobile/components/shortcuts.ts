import * as QuickActions from 'expo-quick-actions'
import { useQuickActionCallback } from 'expo-quick-actions/hooks'
import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useSession } from '@/app/ctx'

/** What shows when the app's icon is held down. iPhones show the first four. */
const SHORTCUTS = [
  { id: 'text', title: 'Text someone', icon: 'symbol:square.and.pencil', path: '/inbox?text=1' },
  { id: 'contact', title: 'Add a contact', icon: 'symbol:person.badge.plus', path: '/contacts?add=1' },
  { id: 'book', title: 'Book a visit', icon: 'symbol:calendar.badge.plus', path: '/appointment/new' },
  { id: 'search', title: 'Search', icon: 'symbol:magnifyingglass', path: '/search' },
]

export function Shortcuts() {
  const router = useRouter()
  const { session } = useSession()
  const [path, setPath] = useState<string | null>(null)

  useQuickActionCallback((action) => {
    setPath(SHORTCUTS.find((s) => s.id === action.id)?.path ?? null)
  })

  // Signed out, there is nothing for them to open.
  useEffect(() => {
    void QuickActions.setItems(
      session
        ? SHORTCUTS.map(({ id, title, icon }) => ({ id, title, icon: Platform.OS === 'ios' ? icon : undefined }))
        : [],
    ).catch(() => {})
  }, [session])

  useEffect(() => {
    if (!session || !path) return
    setPath(null)
    router.push(path as never)
  }, [session, path, router])

  return null
}

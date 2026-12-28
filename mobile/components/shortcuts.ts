import * as QuickActions from 'expo-quick-actions'
import { useQuickActionCallback } from 'expo-quick-actions/hooks'
import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useSession } from '@/app/ctx'
import { openSheets } from '@/components/sheet'

/** What shows when the app's icon is held down. iPhones show the first four, and Android's pictures are in app.json. */
const SHORTCUTS = [
  { id: 'text', title: 'Text someone', ios: 'symbol:square.and.pencil', android: 'shortcut_text', path: '/inbox?text=1' },
  { id: 'contact', title: 'Add a contact', ios: 'symbol:person.badge.plus', android: 'shortcut_contact', path: '/contacts?add=1' },
  { id: 'book', title: 'Book a visit', ios: 'symbol:calendar.badge.plus', android: 'shortcut_book', path: '/appointment/new' },
  { id: 'search', title: 'Search', ios: 'symbol:magnifyingglass', android: 'shortcut_search', path: '/search' },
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
        ? SHORTCUTS.map(({ id, title, ios, android }) => ({ id, title, icon: Platform.OS === 'ios' ? ios : android }))
        : [],
    ).catch(() => {})
  }, [session])

  useEffect(() => {
    if (!session || !path) return
    setPath(null)
    openSheets.closeAll()
    router.push(path as never)
  }, [session, path, router])

  return null
}

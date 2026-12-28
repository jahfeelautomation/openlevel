import { useFocusEffect } from 'expo-router'
import { useCallback } from 'react'
import { api } from '@/lib/api'

/** Opening something counts as reading your alerts about it, on every phone you use. Pass the id once it has loaded. */
export function useSeen(screen: 'conversation' | 'contact' | 'appointment' | 'deal', locationId: string, id?: string) {
  useFocusEffect(
    useCallback(() => {
      if (locationId && id) api.seen({ locationId, screen, id }).catch(() => {})
    }, [screen, locationId, id]),
  )
}

import { useRouter, type Href } from 'expo-router'
import { useSession } from '@/app/ctx'
import { openSheets } from '@/components/sheet'
import { alertPath, type AlertData } from '@/lib/alert-route'
import { api } from '@/lib/api'

/** Opens what an alert is about, in the business it belongs to. */
export function useOpenAlert() {
  const router = useRouter()
  const { locations, selectLocation } = useSession()
  return (data: AlertData | undefined, buttonId?: string) => {
    if (data?.notificationId) api.readAlerts([data.notificationId]).catch(() => {})
    const known = !data?.locationId || locations.some((item) => item.id === data.locationId)
    if (known && data?.locationId) selectLocation(data.locationId)
    openSheets.closeAll()
    router.navigate((known ? alertPath(data, buttonId) : '/notifications') as Href)
  }
}

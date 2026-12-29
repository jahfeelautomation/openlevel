import { useRouter } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native'
import { Text } from '@/components/text'
import { popUp } from '@/components/ask'
import { icons, kindIcon } from '@/components/icons'
import { Empty, errorText, Icon, GREEN, Problem, pull, Screen, useLoad } from '@/components/ui'
import { useOpenAlert } from '@/components/use-open-alert'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'
import { useSession } from '@/app/ctx'
import { COLORS, INK } from '@/lib/colors'

interface AlertItem {
  id: string
  kind: string
  title: string
  body: string
  target: object
  locationId: string
  locationName: string
  createdAt: string
  readAt: string | null
}
interface Page {
  items: AlertItem[]
  unread: number
  next: string | null
}

export default function Alerts() {
  const router = useRouter()
  const { locations } = useSession()
  const openAlert = useOpenAlert()
  const on = useLoad<Page>(() => api.getAlerts(), [])
  const [problem, setProblem] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const page = on.data

  /** Shows the change at once and puts it back if the server says no. */
  const change = async (next: Page, save: () => Promise<unknown>) => {
    const before = page
    on.setData(next)
    setProblem(null)
    try {
      await save()
    } catch (e) {
      on.setData(before)
      setProblem(errorText(e))
    }
  }

  const readAll = () => {
    if (!page) return
    const readAt = new Date().toISOString()
    void change(
      { ...page, unread: 0, items: page.items.map((item) => ({ ...item, readAt: item.readAt ?? readAt })) },
      () => api.readAlerts(),
    )
  }
  const clearAll = () =>
    popUp('Clear every alert?', 'This empties your alerts for every business, on every phone you use.', [
      { text: 'Keep them', style: 'cancel' },
      {
        text: 'Clear all',
        style: 'destructive',
        onPress: () => void change({ items: [], unread: 0, next: null }, () => api.clearAlerts()),
      },
    ])
  const clearOne = (item: AlertItem) =>
    page &&
    change(
      { ...page, unread: page.unread - (item.readAt ? 0 : 1), items: page.items.filter((other) => other.id !== item.id) },
      () => api.clearAlerts([item.id]),
    )

  const more = async () => {
    if (!page?.next || loadingMore) return
    setLoadingMore(true)
    try {
      const older: Page = await api.getAlerts(page.next)
      on.setData((now) => {
        const seen = new Set(now?.items.map((item) => item.id))
        return { ...older, items: [...(now?.items ?? []), ...older.items.filter((item) => !seen.has(item.id))] }
      })
    } catch (e) {
      setProblem(errorText(e))
    }
    setLoadingMore(false)
  }

  return (
    <Screen
      title="Alerts"
      on={on}
      scroll={false}
      right={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Alert settings"
          className="w-12 h-12 items-center justify-center"
          onPress={() => router.push('/alert-settings')}
        >
          <Icon name={icons.settings} color={INK} />
        </Pressable>
      }
    >
      {!!page?.items.length && (
        <View className="flex-row justify-between px-4 border-b border-slate-200">
          <Pressable
            accessibilityRole="button"
            disabled={!page.unread}
            className="min-h-[44px] justify-center"
            onPress={readAll}
          >
            <Text className={page.unread ? 'text-brand-500' : 'text-slate-500'}>Mark all read</Text>
          </Pressable>
          <Pressable accessibilityRole="button" className="min-h-[44px] justify-center" onPress={clearAll}>
            <Text className="text-slate-600">Clear all</Text>
          </Pressable>
        </View>
      )}
      <Problem text={problem} />
      <FlatList
        data={page?.items ?? []}
        keyExtractor={(item) => item.id}
        refreshControl={pull(on)}
        onEndReached={more}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={
          <Empty icon={icons.bell} text="Nothing new. Messages, leads, calls and bookings show up here." />
        }
        ListFooterComponent={loadingMore ? <ActivityIndicator className="py-6" color={GREEN} /> : null}
        renderItem={({ item }) => (
          <View className={`flex-row border-b border-slate-200 ${item.readAt ? '' : 'bg-surface'}`}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${item.readAt ? '' : 'New. '}${item.title}. ${item.body}`}
              className="flex-1 flex-row py-3 pl-4 active:opacity-70"
              onPress={() =>
                openAlert({ ...item.target, locationId: item.locationId, kind: item.kind, notificationId: item.id })
              }
            >
              <View className="w-9 pt-0.5">
                <Icon name={kindIcon(item.kind)} color={item.readAt ? COLORS.slate[400] : GREEN} />
              </View>
              <View className="flex-1">
                <Text className={`text-base ${item.readAt ? 'text-slate-600' : 'text-ink font-semibold'}`}>
                  {item.title}
                </Text>
                {!!item.body && (
                  <Text className="text-slate-500 text-sm mt-0.5" numberOfLines={2}>
                    {item.body}
                  </Text>
                )}
                <Text className="text-slate-500 text-xs mt-1">
                  {ago(item.createdAt)}
                  {locations.length > 1 ? `  ${item.locationName}` : ''}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Clear ${item.title}`}
              className="w-12 items-center justify-center"
              onPress={() => clearOne(item)}
            >
              <Icon name={icons.close} size={16} color={COLORS.slate[400]} />
            </Pressable>
          </View>
        )}
      />
    </Screen>
  )
}

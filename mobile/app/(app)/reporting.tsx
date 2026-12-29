import { useRouter } from 'expo-router'
import { Pressable, View } from 'react-native'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Card, Empty, Screen, useLoad } from '@/components/ui'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { money } from '@/lib/format'
import { dashboardCards, stageBars, type Summary } from '@/lib/sections'

const deals = (n: number) => `${n} ${n === 1 ? 'deal' : 'deals'}`

/** The numbers for this business and its deals by stage (src/features/reporting/ReportingPage.tsx). */
export default function DashboardScreen() {
  const router = useRouter()
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<Summary>(async () => (await api.get(loc, 'reporting')).summary, [loc])
  const stages = on.data?.pipeline?.stages ?? []
  return (
    <Screen top title="Dashboard" on={on}>
      <Text className="mb-4 text-xs text-slate-500">Snapshot of {location?.name ?? 'this business'}</Text>
      <View className="-mx-1.5 mb-2 flex-row flex-wrap">
        {on.data && dashboardCards(on.data).map((card) => (
          <View key={card.key} className="w-1/2 p-1.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${card.label}, ${card.value}, ${card.detail}`}
              onPress={() => router.push(card.path)}
              className="rounded-2xl border border-slate-200 bg-surface p-4 active:bg-slate-50"
            >
              <Text className="text-xs font-bold uppercase tracking-wide text-slate-500">{card.label}</Text>
              <Text className="mt-2 text-2xl font-bold text-ink" numberOfLines={1} adjustsFontSizeToFit>{card.value}</Text>
              <Text className="mt-0.5 text-xs text-slate-500">{card.detail}</Text>
            </Pressable>
          </View>
        ))}
      </View>
      {on.data && !on.data.pipeline && <Empty icon={icons.deal} text="No pipeline yet. Add one in Deals to see your deals by stage here." />}
      {on.data?.pipeline && (
        <Card>
          <Text className="text-sm font-bold text-ink" accessibilityRole="header">{on.data.pipeline.name}</Text>
          <Text className="mb-4 text-xs text-slate-500">
            {deals(stages.reduce((n, s) => n + s.count, 0))} · {money(stages.reduce((n, s) => n + s.valueCents, 0))}
          </Text>
          {stageBars(stages).map((stage) => (
            <View key={stage.id} className="mb-4">
              <View className="mb-1.5 flex-row justify-between">
                <Text className="flex-1 pr-3 text-sm text-ink">{stage.name} <Text className="text-xs text-slate-500">{deals(stage.count)}</Text></Text>
                <Text className="text-sm font-bold text-ink">{money(stage.valueCents)}</Text>
              </View>
              <View className="h-2 overflow-hidden rounded-full bg-slate-100">
                <View className="h-full rounded-full bg-brand-500" style={{ width: `${stage.percent}%` }} />
              </View>
            </View>
          ))}
        </Card>
      )}
    </Screen>
  )
}

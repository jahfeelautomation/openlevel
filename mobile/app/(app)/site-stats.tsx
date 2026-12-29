import { View } from 'react-native'
import { Text } from '@/components/text'
import { COLORS } from '@/lib/colors'

import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { Card, Empty, Heading, GREEN, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { type Counted, dayBars, shares, type SiteStats } from '@/lib/site-stats'

const NOT_READY = {
  no_source: 'Website numbers are not set up on this OpenLevel yet.',
  no_site: 'No website is picked for this business yet. Pick it under Site stats on the computer.',
  unavailable: 'The website numbers cannot be read right now. Pull down to try again.',
}

export default function SiteStatsScreen() {
  const { location } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<SiteStats>(async () => api.get(loc, 'site-stats'), [loc])
  const stats = on.data?.stats

  return (
    <Screen top title="Site stats" on={on}>
      {on.data && on.data.state !== 'ready' ? <Empty icon={icons.stats} text={NOT_READY[on.data.state]} /> : null}
      {stats ? (
        <>
          <Text className="text-slate-500 mb-3">{stats.domain || stats.name}</Text>
          <View className="flex-row gap-3 mb-3">
            <Total label="Today" detail="last 24 hours" count={stats.last24h.visitors} />
            <Total label="7 days" detail="visitors" count={stats.last7d.visitors} />
            <Total label="30 days" detail="visitors" count={stats.last30d.visitors} />
          </View>
          <Days daily={stats.daily} total={stats.last30d.visitors} />
          <List title="Where they came from" rows={stats.sources} none="Nobody yet." />
          <List title="Pages they looked at" rows={stats.topPages} none="No pages yet." />
          <List title="What they did" rows={stats.actions} none="No button presses or forms yet." />
        </>
      ) : null}
      {on.data ? <List title="New contacts by source" rows={on.data.contactsBySource} none="No new contacts yet." /> : null}
    </Screen>
  )
}

function Total({ label, detail, count }: { label: string; detail: string; count: number }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${count} visitors`} className="flex-1 bg-surface rounded-2xl p-4">
      <Text className="text-slate-600 text-sm">{label}</Text>
      <Text className="text-ink text-2xl font-bold mt-1">{Number(count).toLocaleString()}</Text>
      <Text className="text-slate-500 text-xs mt-0.5">{detail}</Text>
    </View>
  )
}

function Days({ daily, total }: { daily: NonNullable<SiteStats['stats']>['daily']; total: number }) {
  return (
    <Card className="mb-3">
      <Heading>Visitors a day</Heading>
      <View accessible accessibilityLabel={`${total} visitors over the last 30 days`} className="flex-row items-end h-24 gap-0.5">
        {dayBars(daily, new Date()).map((bar) => (
          <View
            key={bar.day}
            className="flex-1 rounded-sm"
            style={{ height: Math.max(2, bar.height * 96), backgroundColor: bar.visitors ? GREEN : COLORS.slate[300] }}
          />
        ))}
      </View>
      <View className="flex-row justify-between mt-2">
        <Text className="text-slate-500 text-xs">30 days ago</Text>
        <Text className="text-slate-500 text-xs">Today</Text>
      </View>
    </Card>
  )
}

function List({ title, rows, none }: { title: string; rows: Counted[]; none: string }) {
  return (
    <Card className="mb-3">
      <Heading>{title}</Heading>
      {rows.length === 0 ? <Text className="text-slate-500">{none}</Text> : null}
      {shares(rows).map((row) => (
        <View key={row.label} className="py-2">
          <View className="flex-row justify-between gap-3">
            <Text className="text-ink flex-1" numberOfLines={1}>{row.label}</Text>
            <Text className="text-slate-600">{row.count.toLocaleString()}</Text>
          </View>
          <View className="h-1 rounded-full bg-slate-100 mt-1.5">
            <View className="h-1 rounded-full bg-brand-600" style={{ width: `${row.share * 100}%` }} />
          </View>
        </View>
      ))}
    </Card>
  )
}

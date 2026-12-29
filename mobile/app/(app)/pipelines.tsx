import { useState } from 'react'
import { Pressable, SectionList, View } from 'react-native'
import { Text } from '@/components/text'
import { useRouter } from 'expo-router'
import { INK } from '@/lib/colors'

import { icons } from '@/components/icons'
import { Choices, Empty, Icon, pull, Row, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { board, quietText, startPipeline, type Deal, type Pipeline, type Show } from '@/lib/deals'
import { money } from '@/lib/format'
import { useSession } from '@/app/ctx'

export default function DealsScreen() {
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const router = useRouter()
  const [pipelineId, setPipelineId] = useState<string | null>(null)
  const [show, setShow] = useState<Show | 'mine'>('open')

  const on = useLoad<{ pipelines: Pipeline[]; pipeline: Pipeline | null; deals: Deal[] }>(async () => {
    const { pipelines } = await api.getPipelines(loc)
    const pipeline = startPipeline(pipelines, pipelineId)
    const deals = pipeline ? (await api.getOpportunities(loc, pipeline.id)).opportunities : []
    return { pipelines, pipeline, deals }
  }, [loc, pipelineId])

  const { pipelines = [], pipeline = null, deals = [] } = on.data ?? {}
  const sections = board(pipeline?.stages ?? [], deals, { show: show === 'mine' ? 'open' : show, onlyFor: show === 'mine' ? operator?.id : undefined })
  const total = sections.reduce((sum, one) => sum + one.cents, 0)
  const count = sections.reduce((sum, one) => sum + one.count, 0)

  return (
    <Screen
      top
      title="Deals"
      on={on}
      scroll={false}
      right={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a deal"
          className="w-12 h-12 items-center justify-center"
          onPress={() => router.push(pipeline ? `/deal/new?pipelineId=${pipeline.id}` : '/deal/new')}
        >
          <Icon name={icons.add} color={INK} />
        </Pressable>
      }
    >
      <View className="px-4 pt-3 gap-2">
        {pipelines.length > 1 && (
          <Choices options={pipelines.map((one) => ({ id: one.id, label: one.name }))} value={pipeline?.id ?? ''} onChange={setPipelineId} />
        )}
        <Choices
          options={[{ id: 'open', label: 'Open' }, { id: 'mine', label: 'Mine' }, { id: 'won', label: 'Won' }, { id: 'lost', label: 'Lost' }]}
          value={show}
          onChange={(id) => setShow(id as Show | 'mine')}
        />
      </View>
      <SectionList
        sections={count ? sections : []}
        keyExtractor={(deal) => deal.id}
        refreshControl={pull(on)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        ListHeaderComponent={count ? (
          <Text className="px-4 pt-4 text-ink text-lg font-semibold">{money(total)} in {count} {count === 1 ? 'deal' : 'deals'}</Text>
        ) : null}
        renderSectionHeader={({ section }) => (
          <View className="flex-row justify-between px-4 pt-5 pb-1">
            <Text accessibilityRole="header" className="text-sm font-semibold text-slate-500">{section.title} ({section.count})</Text>
            {section.cents > 0 && <Text className="text-sm text-slate-500">{money(section.cents)}</Text>}
          </View>
        )}
        renderItem={({ item }) => (
          <View className="px-4">
            <Row
              title={item.name}
              detail={[item.contact_name, item.status === 'open' && quietText(item.quiet_since, new Date())].filter(Boolean).join(' · ') || undefined}
              right={Number(item.value_cents) > 0 ? <Text className="text-brand-500 font-semibold">{money(Number(item.value_cents))}</Text> : undefined}
              onPress={() => router.push(`/deal/${item.id}`)}
            />
          </View>
        )}
        ListEmptyComponent={
          <Empty
            icon={icons.deal}
            text={!pipeline ? 'Set up a pipeline on the website and your deals show here.'
              : show === 'won' ? 'No deals won yet.' : show === 'lost' ? 'No deals lost.' : show === 'mine' ? 'You have no open deals.' : 'No open deals. Tap the plus to add one.'}
          />
        }
      />
    </Screen>
  )
}

import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import { Linking, Platform, Pressable, Switch, View } from 'react-native'
import { Text } from '@/components/text'
import { icons } from '@/components/icons'
import { Empty, errorText, Heading, Icon, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { clockLabel, leadLabel } from '@/lib/format'
import { COLORS, GREEN } from '@/lib/colors'

interface Settings {
  timezone?: string
  onlyMine?: boolean
  quiet?: { from: string; to: string } | null
  remindBefore?: number
  summaryAt?: string
  kinds?: Record<string, { push?: boolean; bell?: boolean }>
}
interface Kind {
  kind: string
  label: string
  group: string
}

const halfHours = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
const leads = [5, 10, 15, 30, 60, 120, 1440]
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export const Toggle = ({
  label, value, onChange,
}: {
  label: string
  value: boolean
  onChange: (on: boolean) => void
}) => (
  <Switch
    accessibilityLabel={label}
    value={value}
    onValueChange={onChange}
    trackColor={{ false: COLORS.slate[300], true: COLORS.brand[500] }}
    thumbColor={value ? GREEN : COLORS.slate[200]}
  />
)

type Picking = 'from' | 'to' | 'summary' | 'lead' | null

export default function AlertSettings() {
  const router = useRouter()
  const on = useLoad<{ settings: Settings; kinds: Kind[] }>(() => api.getAlertSettings(), [])
  const [problem, setProblem] = useState<string | null>(null)
  const [picking, setPicking] = useState<Picking>(null)
  // Saves go one at a time, so a quick second switch cannot be undone by the first one landing late.
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const settings = on.data?.settings ?? {}
  const kinds = on.data?.kinds ?? []

  const save = (edit: Partial<Settings>) => {
    if (!on.data) return
    // Quiet hours and the summary follow the clock on this phone.
    const next = { ...settings, ...edit, timezone: timezone() }
    on.setData({ ...on.data, settings: next })
    setProblem(null)
    line.current = line.current
      .then(() => api.saveAlertSettings(next))
      .catch((e) => {
        setProblem(`That change was not saved. ${errorText(e)}`)
        return on.reload()
      })
  }
  const setKind = (kind: string, edit: { push?: boolean; bell?: boolean }) =>
    save({ kinds: { ...settings.kinds, [kind]: { ...settings.kinds?.[kind], ...edit } } })

  const remindBefore = settings.remindBefore ?? 30
  const summaryAt = settings.summaryAt ?? '08:00'
  const options: { value: string | number; label: string; pick: () => void; on: boolean }[] =
    picking === 'lead'
      ? leads.map((value) => ({
          value, label: leadLabel(value), on: value === remindBefore, pick: () => save({ remindBefore: value }),
        }))
      : halfHours.map((value) => ({
          value,
          label: clockLabel(value),
          on: value === (picking === 'summary' ? summaryAt : picking && settings.quiet?.[picking]),
          pick: () => {
            if (picking === 'summary') save({ summaryAt: value })
            else if (picking && settings.quiet) save({ quiet: { ...settings.quiet, [picking]: value } })
          },
        }))

  return (
    <Screen title="Alert settings" on={on}>
      <Problem text={problem} />
      <View className="-mx-4 border-t border-slate-200">
        <Row
          icon={icons.bell}
          title="Check my alerts"
          detail="Finds what is stopping alerts and sends a test"
          onPress={() => router.push('/alert-check')}
          right={<Icon name={icons.next} size={16} />}
        />
        <Row
          title="Only what is mine"
          detail="Skip alerts about leads and chats that belong to someone else or nobody"
          right={<Toggle label="Only what is mine" value={!!settings.onlyMine} onChange={(onlyMine) => save({ onlyMine })} />}
        />
        <Row
          title="Quiet hours"
          detail="Alerts still land in your list, but the phone stays silent"
          right={
            <Toggle
              label="Quiet hours"
              value={!!settings.quiet}
              onChange={(quiet) => save({ quiet: quiet ? { from: '21:00', to: '07:00' } : null })}
            />
          }
        />
        {settings.quiet && (
          <>
            <Row title="Starts" onPress={() => setPicking('from')} right={<Value text={clockLabel(settings.quiet.from)} />} />
            <Row title="Ends" onPress={() => setPicking('to')} right={<Value text={clockLabel(settings.quiet.to)} />} />
          </>
        )}
        <Row
          title="Remind me before appointments"
          onPress={() => setPicking('lead')}
          right={<Value text={leadLabel(remindBefore)} />}
        />
        <Row title="Morning summary" onPress={() => setPicking('summary')} right={<Value text={clockLabel(summaryAt)} />} />
      </View>

      {[...new Set(kinds.map((kind) => kind.group))].map((group) => (
        <View key={group}>
          <View className="flex-row items-end">
            <View className="flex-1">
              <Heading>{group}</Heading>
            </View>
            <Text className="text-slate-500 text-xs w-16 text-center mb-2">Phone</Text>
            <Text className="text-slate-500 text-xs w-16 text-center mb-2">In app</Text>
          </View>
          {kinds
            .filter((kind) => kind.group === group)
            .map(({ kind, label }) => (
              <View key={kind} className="flex-row items-center min-h-[52px] border-b border-slate-200">
                <Text className="text-ink text-base flex-1 pr-2">{label}</Text>
                <View className="w-16 items-center">
                  <Toggle
                    label={`${label} on this phone`}
                    value={settings.kinds?.[kind]?.push !== false}
                    onChange={(push) => setKind(kind, { push })}
                  />
                </View>
                <View className="w-16 items-center">
                  <Toggle
                    label={`${label} in the app list`}
                    value={settings.kinds?.[kind]?.bell !== false}
                    onChange={(bell) => setKind(kind, { bell })}
                  />
                </View>
              </View>
            ))}
        </View>
      ))}
      {!kinds.length && <Empty text="No alert kinds to show." />}
      {Platform.OS === 'android' && (
        <Pressable accessibilityRole="button" className="min-h-[48px] justify-center mt-4" onPress={() => Linking.openSettings()}>
          <Text className="text-brand-500">Change sounds in your phone settings</Text>
        </Pressable>
      )}

      <Sheet
        open={picking !== null}
        onClose={() => setPicking(null)}
        title={
          { from: 'Quiet hours start', to: 'Quiet hours end', summary: 'Morning summary', lead: 'Remind me this long before' }[
            picking ?? 'from'
          ]
        }
      >
        {options.map((option) => (
          <Row
            key={option.value}
            title={option.label}
            onPress={() => {
              option.pick()
              setPicking(null)
            }}
            right={option.on ? <Icon name={icons.task} color={GREEN} /> : undefined}
          />
        ))}
      </Sheet>
    </Screen>
  )
}

const Value = ({ text }: { text: string }) => <Text className="text-brand-500 text-base">{text}</Text>

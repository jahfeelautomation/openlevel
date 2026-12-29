import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { OwnerOnly, SaveBar, SwitchRow, useSettings } from '@/components/business-settings'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Card, Field, Heading, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { HOURS, SWITCHES, type SwitchId } from '@/lib/setup'

type Switches = Record<SwitchId, { on: boolean }>
interface Rules { quietFrom: string; quietUntil: string; helpMessage: string }

const REGISTERED: Record<string, string> = {
  registered: 'Registered. US carriers accept your texts.',
  pending: 'Waiting for the carriers to approve it.',
  brand_approved: 'Your business is approved. The kind of texts you send still needs approval.',
  failed: 'The carriers turned it down. Open Twilio to see why.',
  not_registered: 'Not registered yet. US carriers block business texts until you register in Twilio.',
}
const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`
const ALLOWED = HOURS.filter((h) => h.id.endsWith(':00') && h.id >= '08:00' && h.id <= '21:00')

/** What the business phone may do. Everything starts off and only an owner turns it on. */
export default function PhoneSettings() {
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const owner = operator?.role === 'owner'
  const on = useLoad<Switches>(async () => (await api.get(loc, 'settings/phone')).switches, [loc])
  const { busy, problem, act } = useAct()
  const put = (feature: SwitchId, next: boolean) => act(async () => on.setData((await api.change(loc, 'PUT', 'settings/phone', { feature, on: next })).switches))
  const turn = (s: (typeof SWITCHES)[number], next: boolean) =>
    next
      ? popUp(`Turn on "${s.title}"?`, s.ask, [{ text: 'Not yet', style: 'cancel' }, { text: 'Turn on', onPress: () => void put(s.id, true) }])
      : void put(s.id, false)

  return (
    <Screen title="Phone & texting" on={on}>
      <OwnerOnly owner={owner} />
      <Problem text={problem} />
      {on.data && (
        <Card>
          {SWITCHES.map((s) => <SwitchRow key={s.id} title={s.title} detail={s.detail} value={!!on.data?.[s.id]?.on} disabled={busy || !owner} onChange={(next) => turn(s, next)} />)}
        </Card>
      )}
      <TextingRules />
      <Registration loc={loc} />
    </Screen>
  )
}

/** Hours can only be made shorter than the legal 8am to 9pm. */
function TextingRules() {
  const page = useSettings<Rules>('phone-compliance', {
    method: 'PUT',
    read: ({ settings }) => ({ quietFrom: clock(settings.hours.from), quietUntil: clock(settings.hours.until), helpMessage: settings.helpMessage ?? '' }),
  })
  const { value } = page
  if (!value) return <Problem text={page.on.error} />
  return (
    <>
      <Heading>When texts may go out</Heading>
      <Text className="mb-3 text-sm text-slate-600">The law allows 8 AM to 9 PM where your contact lives. You can make it shorter.</Text>
      <Pick label="From" options={ALLOWED.slice(0, -1)} value={value.quietFrom} onChange={(quietFrom) => page.edit({ quietFrom })} />
      <Pick label="Until" options={ALLOWED.slice(1)} value={value.quietUntil} onChange={(quietUntil) => page.edit({ quietUntil })} />
      <Field label="Answer when someone texts HELP" value={value.helpMessage} onChangeText={(helpMessage) => page.edit({ helpMessage })} multiline maxLength={320} />
      <SaveBar
        page={{ ...page, changed: page.changed && page.owner }}
        onSave={() => void page.save(({ quietFrom, quietUntil, helpMessage }) => ({
          ...(quietFrom && { quietFrom: Number(quietFrom.slice(0, 2)) }),
          ...(quietUntil && { quietUntil: Number(quietUntil.slice(0, 2)) }),
          ...(helpMessage !== undefined && { helpMessage }),
        }))}
      />
    </>
  )
}

function Registration({ loc }: { loc: string }) {
  const { data, error } = useLoad<{ summary: string; reason?: string }>(() => api.get(loc, 'settings/phone-compliance/a2p'), [loc])
  return (
    <>
      <Heading>US texting registration</Heading>
      <Card><Text className="text-sm text-slate-600">{error ? 'Twilio did not answer, so this is not known right now.' : data ? (REGISTERED[data.summary] ?? data.reason ?? 'Not known yet.') : 'Checking...'}</Text></Card>
    </>
  )
}

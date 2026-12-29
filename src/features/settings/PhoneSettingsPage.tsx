import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { Label } from '../../components/ui/label'
import { PageSpinner } from '../../components/ui/spinner'
import { Textarea } from '../../components/ui/textarea'
import { api } from '../../lib/api'
import { Dialog, OwnerOnly, Panel, Problem, selectClass, SettingsPage, SwitchLine, useLoaded, usePhoneOwner, useWork } from './phone-parts'
import { changesTo, HOURS, SWITCHES, type SwitchId } from './phone-setup'

const REGISTERED: Record<string, string> = {
  registered: 'Registered. US carriers accept your texts.',
  pending: 'Waiting for the carriers to approve it.',
  brand_approved: 'Your business is approved. The kind of texts you send still needs approval.',
  failed: 'The carriers turned it down. Open Twilio to see why.',
  not_registered: 'Not registered yet. US carriers block business texts until you register in Twilio.',
}

/** What the business phone may do (workflows/dialer, two-way-sms). Everything starts off and only an owner turns it on. */
export function PhoneSettingsPage() {
  const { loc, owner } = usePhoneOwner()
  const on = useLoaded(async (l) => (await api.phoneSwitches(l)).switches, loc)
  const { busy, problem, work, clear } = useWork()
  const [asking, setAsking] = useState<SwitchId | null>(null)
  const ask = SWITCHES.find((s) => s.id === asking)
  const put = (feature: SwitchId, next: boolean) => work(async () => on.setData((await api.setPhoneSwitch(loc, feature, next)).switches))

  if (!on.data && !on.error) return <PageSpinner label="Loading phone settings" />
  return (
    <SettingsPage title="Phone & texting" detail="What your business phone may do. Everything is off until an owner turns it on.">
      <OwnerOnly owner={owner} />
      <Problem text={on.error ?? (asking ? null : problem)} />
      {on.data ? (
        <Panel>
          <div className="divide-y divide-slate-100">
            {SWITCHES.map((s) => (
              <SwitchLine
                key={s.id}
                title={s.title}
                detail={s.detail}
                on={!!on.data?.[s.id]?.on}
                disabled={busy || !owner}
                onChange={(next) => {
                  clear()
                  if (next) setAsking(s.id)
                  else void put(s.id, false)
                }}
              />
            ))}
          </div>
        </Panel>
      ) : null}
      <TextingRules key={`rules-${loc}`} loc={loc} owner={owner} />
      <Registration loc={loc} />
      {ask ? (
        <Dialog title={`Turn on "${ask.title}"?`} busy={busy} onClose={() => setAsking(null)}>
          <p className="text-sm text-slate-600">{ask.ask}</p>
          <Problem text={problem} />
          <Button disabled={busy} onClick={() => void put(ask.id, true).then((ok) => ok && setAsking(null))}>{busy ? 'Turning on…' : 'Turn on'}</Button>
        </Dialog>
      ) : null}
    </SettingsPage>
  )
}

interface Rules { quietFrom: number; quietUntil: number; helpMessage: string }
const hourLabel = (hour: number) => HOURS.find((h) => h.id === `${String(hour).padStart(2, '0')}:00`)?.label
const LEGAL = Array.from({ length: 14 }, (_, i) => i + 8)

/** Hours can only be made shorter than the legal 8am to 9pm. */
function TextingRules({ loc, owner }: { loc: string; owner: boolean }) {
  const read = ({ settings }: Awaited<ReturnType<typeof api.textingRules>>): Rules => ({ quietFrom: settings.hours.from, quietUntil: settings.hours.until, helpMessage: settings.helpMessage ?? '' })
  const on = useLoaded(async (l) => read(await api.textingRules(l)), loc)
  const [edits, setEdits] = useState<Partial<Rules>>({})
  const { busy, problem, work } = useWork()
  if (!on.data) return <Problem text={on.error} />
  const value = { ...on.data, ...edits }
  const changes = changesTo(on.data, value)
  const edit = (next: Partial<Rules>) => setEdits((was) => ({ ...was, ...next }))
  const save = () => work(async () => { on.setData(read(await api.updateTextingRules(loc, changes))); setEdits({}) })
  return (
    <Panel title="When texts may go out" detail="The law allows 8 AM to 9 PM where your contact lives. You can make it shorter.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="texts-from">From</Label>
          <select id="texts-from" className={selectClass} disabled={!owner} value={value.quietFrom} onChange={(e) => edit({ quietFrom: Number(e.target.value) })}>
            {LEGAL.filter((h) => h < value.quietUntil).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </div>
        <div>
          <Label htmlFor="texts-until">Until</Label>
          <select id="texts-until" className={selectClass} disabled={!owner} value={value.quietUntil} onChange={(e) => edit({ quietUntil: Number(e.target.value) })}>
            {LEGAL.filter((h) => h > value.quietFrom).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </div>
      </div>
      <Label htmlFor="help-text" className="mt-3 block">Answer when someone texts HELP</Label>
      <Textarea id="help-text" className="mt-1" rows={3} maxLength={320} disabled={!owner} value={value.helpMessage} onChange={(e) => edit({ helpMessage: e.target.value })} />
      <Problem text={problem} />
      <Button size="sm" className="mt-3" disabled={!owner || busy || !Object.keys(changes).length} onClick={() => void save()}>{busy ? 'Saving…' : 'Save texting rules'}</Button>
    </Panel>
  )
}

function Registration({ loc }: { loc: string }) {
  const { data, error } = useLoaded((l) => api.textingRegistration(l), loc)
  return (
    <Panel title="US texting registration">
      <p className="text-sm text-slate-600">{error ? 'Twilio did not answer, so this is not known right now.' : data ? (REGISTERED[data.summary] ?? data.reason ?? 'Not known yet.') : 'Checking…'}</p>
    </Panel>
  )
}

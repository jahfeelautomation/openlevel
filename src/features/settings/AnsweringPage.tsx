import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { PageSpinner } from '../../components/ui/spinner'
import { Textarea } from '../../components/ui/textarea'
import { api } from '../../lib/api'
import { formatPhone } from '../../lib/utils'
import { OwnerOnly, Panel, Problem, selectClass, SettingsPage, SwitchLine, useLoaded, usePhoneOwner, useWork } from './phone-parts'
import { type Answering, answersToSave, changesTo, dayHours, DAYS, HOURS, setDay } from './phone-setup'

const ZONES = [
  { id: 'America/New_York', label: 'Eastern' }, { id: 'America/Chicago', label: 'Central' }, { id: 'America/Denver', label: 'Mountain' },
  { id: 'America/Phoenix', label: 'Arizona' }, { id: 'America/Los_Angeles', label: 'Pacific' }, { id: 'America/Anchorage', label: 'Alaska' }, { id: 'Pacific/Honolulu', label: 'Hawaii' },
]

/** What happens when someone calls the business number (workflows/inbound-calls/CONTEXT.md). Saving never turns calls on. */
export function AnsweringPage() {
  const { loc, owner } = usePhoneOwner()
  return <AnsweringForm key={loc} loc={loc} owner={owner} />
}

function AnsweringForm({ loc, owner }: { loc: string; owner: boolean }) {
  const on = useLoaded(async (l) => (await api.answering(l)).settings, loc)
  const [edits, setEdits] = useState<Partial<Answering>>({})
  const { busy, problem, work } = useWork()

  if (!on.data) return on.error ? <SettingsPage title="Answering calls" detail=""><Problem text={on.error} /></SettingsPage> : <PageSpinner label="Loading how calls are answered" />
  const saved = on.data
  const value = { ...saved, ...edits }
  const changed = Object.keys(changesTo(saved, value)).length > 0
  const edit = (next: Partial<Answering>) => setEdits((was) => ({ ...was, ...next }))
  const save = () => work(async () => { on.setData((await api.updateAnswering(loc, answersToSave(saved, value))).settings); setEdits({}) })
  const zones = ZONES.some((z) => z.id === value.timezone) ? ZONES : [...ZONES, { id: value.timezone, label: value.timezone }]

  return (
    <SettingsPage
      title="Answering calls"
      detail="Calls are answered this way once Answer calls is on in Phone & texting."
      action={<Button size="sm" disabled={!owner || !changed || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</Button>}
    >
      <OwnerOnly owner={owner} />
      <Problem text={problem} />
      <fieldset disabled={!owner} className="space-y-4">
        <Panel title="Ring this phone" detail="Leave it empty to send every call to voicemail.">
          <Input aria-label="Ring this phone" type="tel" value={'forwardTo' in edits ? (edits.forwardTo ?? '') : formatPhone(saved.forwardTo)} placeholder="(404) 555-0173" onChange={(e) => edit({ forwardTo: e.target.value })} />
        </Panel>

        <Panel title="Opening hours" detail="Outside these hours callers go to voicemail.">
          <SwitchLine title="Always open" on={!value.hours} disabled={!owner} onChange={(always) => edit({ hours: always ? null : setDay(null, 'sun', null) })} />
          {value.hours ? (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {DAYS.map((d) => {
                const span = dayHours(value.hours, d.id)
                return (
                  <li key={d.id} className="grid grid-cols-[7rem_1fr] items-center gap-3 py-2 sm:grid-cols-[8rem_1fr]">
                    <label className="flex items-center gap-2 text-sm text-slate-900">
                      <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!span} onChange={(e) => edit({ hours: setDay(value.hours, d.id, e.target.checked ? ['09:00', '17:00'] : null) })} />
                      {d.label}
                    </label>
                    {span ? (
                      <div className="grid grid-cols-2 gap-2">
                        <select aria-label={`${d.label} opens`} className={selectClass} value={span[0]} onChange={(e) => edit({ hours: setDay(value.hours, d.id, [e.target.value, span[1]]) })}>
                          {HOURS.filter((h) => h.id < span[1]).map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
                        </select>
                        <select aria-label={`${d.label} closes`} className={selectClass} value={span[1]} onChange={(e) => edit({ hours: setDay(value.hours, d.id, [span[0], e.target.value]) })}>
                          {HOURS.filter((h) => h.id > span[0]).map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
                        </select>
                      </div>
                    ) : <span className="text-sm text-slate-500">Closed</span>}
                  </li>
                )
              })}
            </ul>
          ) : null}
          <Label htmlFor="zone" className="mt-3 block">Time zone</Label>
          <select id="zone" className={`mt-1 ${selectClass}`} value={value.timezone} onChange={(e) => edit({ timezone: e.target.value })}>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
          </select>
        </Panel>

        <Panel title="Voicemail greeting">
          <Textarea aria-label="Voicemail greeting" rows={3} maxLength={500} value={value.greeting} onChange={(e) => edit({ greeting: e.target.value })} />
        </Panel>

        <Panel title="Recording and text">
          <SwitchLine title="Record calls" detail="Callers hear a notice first" on={value.record.on} disabled={!owner} onChange={(next) => edit({ record: { ...value.record, on: next } })} />
          <SwitchLine title="Turn calls into text" detail="Calls in and out. Customers hear a notice first. Twilio charges extra by the minute." on={value.transcribe.on} disabled={!owner} onChange={(next) => edit({ transcribe: { on: next } })} />
          {value.record.on || value.transcribe.on ? (
            <div className="pb-2">
              <Label htmlFor="notice">Notice customers hear</Label>
              <Textarea id="notice" className="mt-1" rows={2} maxLength={500} value={value.record.notice} onChange={(e) => edit({ record: { ...value.record, notice: e.target.value } })} />
            </div>
          ) : null}
          <SwitchLine title="Text back missed calls" detail="Needs Send texts to be on" on={value.textBack.on} disabled={!owner} onChange={(next) => edit({ textBack: { ...value.textBack, on: next } })} />
          {value.textBack.on ? (
            <div>
              <Label htmlFor="text-back">Text to send</Label>
              <Textarea id="text-back" className="mt-1" rows={2} maxLength={320} value={value.textBack.message} onChange={(e) => edit({ textBack: { ...value.textBack, message: e.target.value } })} />
            </div>
          ) : null}
        </Panel>
      </fieldset>
    </SettingsPage>
  )
}

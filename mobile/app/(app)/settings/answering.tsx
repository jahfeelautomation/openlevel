import { useState } from 'react'
import { OwnerOnly, SaveBar, SwitchRow, useSettings } from '@/components/business-settings'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Card, Field, Heading, Row, Screen, Sheet } from '@/components/ui'
import { clockLabel } from '@/lib/format'
import { phoneLabel } from '@/lib/people'
import { DAYS, dayHours, HOURS, hoursLine, setDay, withNumbers, type DayName, type Hours } from '@/lib/setup'

interface Settings {
  forwardTo: string | null
  timezone: string
  hours: Hours
  greeting: string
  record: { on: boolean; notice: string }
  transcribe: { on: boolean }
  textBack: { on: boolean; message: string }
}
const ZONES = [
  { id: 'America/New_York', label: 'Eastern' }, { id: 'America/Chicago', label: 'Central' }, { id: 'America/Denver', label: 'Mountain' },
  { id: 'America/Phoenix', label: 'Arizona' }, { id: 'America/Los_Angeles', label: 'Pacific' }, { id: 'America/Anchorage', label: 'Alaska' }, { id: 'Pacific/Honolulu', label: 'Hawaii' },
]

/** What happens when someone calls the business number (workflows/inbound-calls/CONTEXT.md). Saving never turns calls on. */
export default function AnsweringSettings() {
  const page = useSettings<Settings>('phone-inbound', { method: 'PUT', read: (answer) => answer.settings })
  const { value, owner } = page
  const [day, setDayOpen] = useState<DayName | null>(null)
  const span = value && day ? dayHours(value.hours, day) : null
  const zones = value && !ZONES.some((z) => z.id === value.timezone) ? [...ZONES, { id: value.timezone, label: value.timezone }] : ZONES

  return (
    <Screen title="Answering calls" on={page.on}>
      {value && (
        <>
          <OwnerOnly owner={owner} />
          <Text className="mb-3 text-sm text-slate-600">Calls start being answered this way once Answer calls is on in Phone & texting.</Text>
          <Field label="Ring this phone" value={phoneLabel(value.forwardTo ?? '')} onChangeText={(forwardTo) => page.edit({ forwardTo })} keyboardType="phone-pad" placeholder="Empty sends every call to voicemail" />
          <Heading>Opening hours</Heading>
          <Card>
            <SwitchRow title="Always open" detail={value.hours ? hoursLine(value.hours) : undefined} value={!value.hours} onChange={(always) => page.edit({ hours: always ? null : setDay(null, 'sun', null) })} />
          </Card>
          {!!value.hours && DAYS.map((d) => {
            const open = dayHours(value.hours, d.id)
            return <Row key={d.id} title={d.label} detail={open ? (open[0] === '00:00' && open[1] === '24:00' ? 'All day' : `${clockLabel(open[0])} to ${HOURS.find((h) => h.id === open[1])?.label ?? clockLabel(open[1])}`) : 'Closed'} onPress={() => setDayOpen(d.id)} />
          })}
          <Pick label="Time zone" options={zones} value={value.timezone} onChange={(timezone) => page.edit({ timezone })} />
          <Field label="Voicemail greeting" value={value.greeting} onChangeText={(greeting) => page.edit({ greeting })} multiline maxLength={500} />
          <Card>
            <SwitchRow title="Record calls" detail="Callers hear a notice first" value={value.record.on} onChange={(on) => page.edit({ record: { ...value.record, on } })} />
            <SwitchRow title="Turn calls into text" detail="Calls in and out. Customers hear a notice first. Twilio charges extra by the minute." value={value.transcribe.on} onChange={(on) => page.edit({ transcribe: { on }, record: value.record })} />
            {(value.record.on || value.transcribe.on) && <Field label="Notice customers hear" value={value.record.notice} onChangeText={(notice) => page.edit({ record: { ...value.record, notice } })} multiline maxLength={500} />}
            <SwitchRow title="Text back missed calls" detail="Needs Send texts to be on" value={value.textBack.on} onChange={(on) => page.edit({ textBack: { ...value.textBack, on } })} />
            {value.textBack.on && <Field label="Text to send" value={value.textBack.message} onChangeText={(message) => page.edit({ textBack: { ...value.textBack, message } })} multiline maxLength={320} />}
          </Card>
          <SaveBar
            page={{ ...page, changed: page.changed && owner }}
            onSave={() => void page.save((changes) => {
              if ((value.record.on || value.transcribe.on) && !value.record.notice.trim()) throw new Error('Write the notice customers hear first.')
              if (value.textBack.on && !value.textBack.message.trim()) throw new Error('Write the text to send after a missed call.')
              return { ...withNumbers(changes, { forwardTo: 'The phone to ring' }), ...(changes.greeting !== undefined && { greeting: changes.greeting }) }
            })}
          />
          <Sheet open={!!day} title={DAYS.find((d) => d.id === day)?.label ?? ''} onClose={() => setDayOpen(null)}>
            {day && (
              <>
                <SwitchRow title="Open" value={!!span} onChange={(on) => page.edit({ hours: setDay(value.hours, day, on ? ['09:00', '17:00'] : null) })} />
                {span && (
                  <>
                    <Pick label="Opens" options={HOURS.filter((h) => h.id < span[1])} value={span[0]} onChange={(from) => page.edit({ hours: setDay(value.hours, day, [from, span[1]]) })} />
                    <Pick label="Closes" options={HOURS.filter((h) => h.id > span[0])} value={span[1]} onChange={(until) => page.edit({ hours: setDay(value.hours, day, [span[0], until]) })} />
                  </>
                )}
              </>
            )}
          </Sheet>
        </>
      )}
    </Screen>
  )
}

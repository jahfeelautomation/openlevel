import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { Connection, KeyNames, SaveBar, useSettings, type Status } from '@/components/business-settings'
import { Text } from '@/components/text'
import { Toggle } from '@/components/toggle'
import { Card, Choices, Field, Heading, Problem, Screen, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'
import { phoneLabel } from '@/lib/people'
import { withNumbers } from '@/lib/setup'

interface Settings {
  emailProvider: 'brevo' | 'none'; fromEmail: string | null; fromName: string | null
  smsProvider: 'twilio' | 'none'; smsFrom: string | null
  postalAddress: string | null; leadAlertTo: string | null
  email: Status; sms: Status
}
interface Automation { on: boolean; changedAt: string | null; changedBy: string | null }

/** Email and text sending, and whether automations may send (src/features/settings/SendingSettingsPage.tsx). */
export default function SendingSettings() {
  const page = useSettings<Settings>('sending')
  const { value, slug } = page

  return (
    <Screen title="Email & SMS" on={page.on}>
      {value && (
        <>
          <Connection title="Email" status={value.email} changed={value.emailProvider !== page.on.data?.emailProvider || value.fromEmail !== page.on.data?.fromEmail} />
          <Choices options={[{ id: 'brevo', label: 'Brevo' }, { id: 'none', label: 'No email yet' }]} value={value.emailProvider} onChange={(emailProvider) => page.edit({ emailProvider })} />
          {value.emailProvider !== 'none' && (
            <>
              <Field label="From email" value={value.fromEmail ?? ''} onChangeText={(fromEmail) => page.edit({ fromEmail })} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
              <Field label="From name" value={value.fromName ?? ''} onChangeText={(fromName) => page.edit({ fromName })} />
              <Field label="Mailing address, shown at the bottom of campaigns" value={value.postalAddress ?? ''} onChangeText={(postalAddress) => page.edit({ postalAddress })} multiline />
            </>
          )}
          <Connection title="Texts" status={value.sms} changed={value.smsProvider !== page.on.data?.smsProvider || value.smsFrom !== page.on.data?.smsFrom} />
          <Choices options={[{ id: 'twilio', label: 'Twilio' }, { id: 'none', label: 'No texts yet' }]} value={value.smsProvider} onChange={(smsProvider) => page.edit({ smsProvider })} />
          {value.smsProvider !== 'none' && (
            <Field label="Text from" value={phoneLabel(value.smsFrom ?? '')} onChangeText={(smsFrom) => page.edit({ smsFrom })} keyboardType="phone-pad" placeholder="(404) 555-0100" />
          )}
          <Field label="Your cell, for a text when a new lead comes in" value={phoneLabel(value.leadAlertTo ?? '')} onChangeText={(leadAlertTo) => page.edit({ leadAlertTo })} keyboardType="phone-pad" />
          <SaveBar page={page} onSave={() => void page.save((changes) => withNumbers(changes, { smsFrom: 'Text from', leadAlertTo: 'Your cell' }))} />
          <AutomationSending />
          <KeyNames names={[...(value.emailProvider === 'brevo' ? [`${slug}:brevo:api_key`] : []), ...(value.smsProvider === 'twilio' ? [`${slug}:twilio:account_sid`, `${slug}:twilio:auth_token`] : [])]} />
        </>
      )}
    </Screen>
  )
}

/** Off until an owner turns it on. With it off, automations only write down what they would have sent. */
function AutomationSending() {
  const loc = useSession().location?.id ?? ''
  const { data, setData, error } = useLoad<Automation>(() => api.get(loc, 'settings/automation-sending'), [loc])
  const { busy, problem, act } = useAct()
  const turn = (on: boolean) =>
    popUp(on ? 'Let automations send?' : 'Stop automations sending?', on
      ? 'Automations that are live will send real texts and emails to your contacts. People who opted out are never messaged, and texts only go out between 8am and 9pm.'
      : 'Automations keep running, but their texts and emails are only written down, not sent.', [
      { text: 'Cancel', style: 'cancel' },
      { text: on ? 'Let them send' : 'Stop sending', style: on ? 'default' : 'destructive', onPress: () => void act(async () => setData(await api.change(loc, 'PUT', 'settings/automation-sending', { on }))) },
    ])
  return (
    <>
      <Heading>Automations</Heading>
      <Card>
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-3">
            <Text className="text-base font-bold text-ink">Automations may send</Text>
            <Text className="text-sm text-slate-600">{data?.on ? 'Real texts and emails go out.' : 'Texts and emails are written down, not sent.'}</Text>
            {!!data?.changedAt && <Text className="text-xs text-slate-500">{[`Changed ${ago(data.changedAt)}`, data.changedBy && `by ${data.changedBy}`].filter(Boolean).join(' ')}</Text>}
          </View>
          <Toggle label="Automations may send" value={!!data?.on} disabled={!data || busy} onChange={turn} />
        </View>
        <Problem text={problem ?? error} />
      </Card>
    </>
  )
}

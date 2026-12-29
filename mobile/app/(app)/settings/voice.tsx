import { Connection, KeyNames, SaveBar, useSettings, type Status } from '@/components/business-settings'
import { Choices, Field, Heading, Screen } from '@/components/ui'
import { phoneLabel } from '@/lib/people'
import { withNumbers } from '@/lib/setup'

interface Settings extends Status {
  provider: 'twilio' | 'vapi' | 'none'
  fromNumber: string | null; operatorNumber: string | null
  vapiAssistantId: string | null; vapiPhoneNumberId: string | null
}

/** Which service places calls (src/features/settings/VoiceSettingsPage.tsx). */
export default function VoiceSettings() {
  const page = useSettings<Settings>('voice')
  const { value, slug } = page
  return (
    <Screen title="Voice" on={page.on}>
      {value && (
        <>
          <Connection title="Calling" status={value} changed={page.changed} />
          <Heading>Who places the call</Heading>
          <Choices
            options={[{ id: 'twilio', label: 'You, with Twilio' }, { id: 'vapi', label: 'AI, with Vapi' }, { id: 'none', label: 'Nobody yet' }]}
            value={value.provider}
            onChange={(provider) => page.edit({ provider })}
          />
          {value.provider === 'twilio' && (
            <>
              <Field label="Call from" value={phoneLabel(value.fromNumber ?? '')} onChangeText={(fromNumber) => page.edit({ fromNumber })} keyboardType="phone-pad" placeholder="(404) 555-0100" />
              <Field label="Your cell, which rings first" value={phoneLabel(value.operatorNumber ?? '')} onChangeText={(operatorNumber) => page.edit({ operatorNumber })} keyboardType="phone-pad" />
            </>
          )}
          {value.provider === 'vapi' && (
            <>
              <Field label="Vapi assistant ID" value={value.vapiAssistantId ?? ''} onChangeText={(vapiAssistantId) => page.edit({ vapiAssistantId })} autoCapitalize="none" autoCorrect={false} />
              <Field label="Vapi phone number ID" value={value.vapiPhoneNumberId ?? ''} onChangeText={(vapiPhoneNumberId) => page.edit({ vapiPhoneNumberId })} autoCapitalize="none" autoCorrect={false} />
            </>
          )}
          <SaveBar page={page} onSave={() => void page.save((changes) => withNumbers(changes, { fromNumber: 'Call from', operatorNumber: 'Your cell' }))} />
          <KeyNames
            names={value.provider === 'twilio' ? [`${slug}:twilio:account_sid`, `${slug}:twilio:auth_token`]
              : value.provider === 'vapi' ? [`${slug}:vapi:api_key`, `${slug}:vapi:webhook_secret`] : []}
          />
        </>
      )}
    </Screen>
  )
}

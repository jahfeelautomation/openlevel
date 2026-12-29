import { Connection, KeyNames, SaveBar, useSettings, type Status } from '@/components/business-settings'
import { Text } from '@/components/text'
import { Choices, Field, Heading, Screen } from '@/components/ui'

interface Settings extends Status { provider: 'stripe' | 'square' | 'none'; squareLocationId: string | null }

/** Which company takes card payments (src/features/settings/PaymentsSettingsPage.tsx). OpenLevel never handles the money. */
export default function PaymentsSettings() {
  const page = useSettings<Settings>('payments')
  const { value, slug } = page
  return (
    <Screen title="Payments" on={page.on}>
      {value && (
        <>
          <Text className="mb-3 text-sm text-slate-600">Card payments go straight to your own Stripe or Square account. OpenLevel never holds the money.</Text>
          <Connection title="Card payments" status={value} changed={page.changed} />
          <Heading>Who takes the payment</Heading>
          <Choices
            options={[{ id: 'stripe', label: 'Stripe' }, { id: 'square', label: 'Square' }, { id: 'none', label: 'Nobody yet' }]}
            value={value.provider}
            onChange={(provider) => page.edit({ provider })}
          />
          {value.provider === 'square' && (
            <Field label="Square location ID" value={value.squareLocationId ?? ''} onChangeText={(squareLocationId) => page.edit({ squareLocationId })} autoCapitalize="none" autoCorrect={false} />
          )}
          <SaveBar page={page} onSave={() => void page.save()} />
          <KeyNames
            names={value.provider === 'none' ? [] : value.provider === 'square'
              ? [`${slug}:square:access_token`, `${slug}:square:webhook_signature_key`]
              : [`${slug}:stripe:secret_key`, `${slug}:stripe:webhook_secret`]}
          />
        </>
      )}
    </Screen>
  )
}

import { Connection, KeyNames, SaveBar, useSettings, type Status } from '@/components/business-settings'
import { Text } from '@/components/text'
import { Field, Screen } from '@/components/ui'

const IDS = {
  facebook: [['facebookPageId', 'Facebook Page ID', '102934857261']],
  instagram: [['instagramUserId', 'Instagram user ID', '17841405822304914']],
  linkedin: [['linkedinAuthorUrn', 'LinkedIn author', 'urn:li:organization:12345']],
  x: [],
  google_business: [['googleAccountId', 'Google account ID', '1098765432109876543'], ['googleLocationId', 'Google location ID', '12345678901234567']],
} as const
type Channel = keyof typeof IDS
type Id = 'facebookPageId' | 'instagramUserId' | 'linkedinAuthorUrn' | 'googleAccountId' | 'googleLocationId'
type Settings = Record<Id, string | null> & { channels: Record<Channel, Status> }
const NAMES: [Channel, string][] = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['linkedin', 'LinkedIn'], ['x', 'X'], ['google_business', 'Google Business']]

/** The pages and profiles posts go out on (src/features/settings/SocialSettingsPage.tsx). */
export default function SocialSettings() {
  const page = useSettings<Settings>('social')
  const { value, slug } = page
  return (
    <Screen title="Social" on={page.on}>
      {value && (
        <>
          <Text className="mb-3 text-sm text-slate-600">Where the Social Planner posts, and where Google reviews come from.</Text>
          {NAMES.map(([channel, name]) => (
            <Connection key={channel} title={name} status={value.channels[channel]} changed={IDS[channel].some(([id]) => value[id] !== page.on.data?.[id])} />
          ))}
          {NAMES.flatMap(([channel]) => IDS[channel].map(([id, label, placeholder]) => (
            <Field key={id} label={label} value={value[id] ?? ''} placeholder={placeholder} onChangeText={(text) => page.edit({ [id]: text })} autoCapitalize="none" autoCorrect={false} />
          )))}
          <SaveBar page={page} onSave={() => void page.save()} />
          <KeyNames names={[`${slug}:facebook:page_token`, `${slug}:instagram:access_token`, `${slug}:linkedin:access_token`, `${slug}:x:access_token`, `${slug}:google_business:access_token`]} />
        </>
      )}
    </Screen>
  )
}

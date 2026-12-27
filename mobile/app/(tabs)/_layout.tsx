import { Redirect, Tabs } from 'expo-router'
import type { ColorValue } from 'react-native'
import { BusinessBar } from '@/components/BusinessBar'
import { icons } from '@/components/icons'
import { Icon, type IconName, LIME } from '@/components/ui'
import { useSession } from '../ctx'

const tab = (title: string, name: IconName) => ({
  title,
  tabBarIcon: ({ color }: { color: ColorValue }) => <Icon name={name} color={color as string} size={24} />,
})

export default function TabLayout() {
  const { session, isLoading, location } = useSession()
  if (isLoading) return null
  if (!session) return <Redirect href="/login" />

  return (
    // A new key per business, so nothing from the last one stays on screen.
    <Tabs
      key={location?.id ?? 'none'}
      backBehavior="history"
      screenOptions={{
        tabBarActiveTintColor: LIME,
        tabBarInactiveTintColor: '#a1a1aa',
        tabBarStyle: { backgroundColor: '#09090b', borderTopColor: '#27272a' },
        header: () => <BusinessBar />,
      }}
    >
      <Tabs.Screen name="index" options={tab('Today', icons.home)} />
      <Tabs.Screen name="inbox" options={tab('Inbox', icons.inbox)} />
      <Tabs.Screen name="contacts" options={tab('Contacts', icons.people)} />
      <Tabs.Screen name="calendar" options={tab('Calendar', icons.calendar)} />
      <Tabs.Screen name="more" options={tab('More', icons.more)} />
      {/* Reached from Today, More and alerts. The bottom bar keeps five. */}
      <Tabs.Screen name="pipelines" options={{ ...tab('Deals', icons.deal), href: null }} />
      <Tabs.Screen name="reviews" options={{ ...tab('Reviews', icons.star), href: null }} />
    </Tabs>
  )
}

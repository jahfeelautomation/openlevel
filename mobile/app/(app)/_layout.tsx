import { Redirect, Stack } from 'expo-router'
import { Fragment } from 'react'
import { useSession } from '@/app/ctx'
import { MenuFrame } from '@/components/menu'
import { COLORS } from '@/lib/colors'

export const unstable_settings = {
  // Opening straight into a conversation or contact still leaves Today behind it.
  initialRouteName: 'index',
}

export default function SignedInLayout() {
  const { session, isLoading, location } = useSession()
  if (isLoading) return null
  if (!session) return <Redirect href="/login" />

  return (
    <MenuFrame>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: { backgroundColor: COLORS.canvas } }}
        // Each screen starts fresh for a new business, so nothing from the last one stays on it.
        screenLayout={({ children }) => <Fragment key={location?.id ?? 'none'}>{children}</Fragment>}
      />
    </MenuFrame>
  )
}

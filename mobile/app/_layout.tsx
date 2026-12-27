import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { DarkTheme, Stack, ThemeProvider, useRouter, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import 'react-native-reanimated';
import './global.css';

import { opensApp } from '@/lib/alert-buttons';
import { alertPath, type AlertData } from '@/lib/alert-route';
import { api } from '@/lib/api';
import { finishButtons } from '@/lib/push';
import { SessionProvider, useSession } from './ctx';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Opening straight into a conversation or contact still leaves the tabs behind it.
  initialRouteName: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  // Expo Router uses Error Boundaries to catch errors in the navigation tree.
  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <SessionProvider>
      <RootLayoutNav />
    </SessionProvider>
  );
}

/** Opens what an alert is about, in the business it belongs to. */
function AlertTaps() {
  const router = useRouter();
  const { session, locations, selectLocation } = useSession();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!session || !response || !opensApp(response.actionIdentifier)) return;
    const data = response.notification.request.content.data as AlertData;
    Notifications.clearLastNotificationResponse();
    if (data?.notificationId) api.readAlerts([data.notificationId]).catch(() => {});
    const known = !data?.locationId || locations.some((item) => item.id === data.locationId);
    if (known && data?.locationId) selectLocation(data.locationId);
    router.push((known ? alertPath(data, response.actionIdentifier) : '/notifications') as Href);
  }, [session, response, locations]);

  useEffect(() => {
    const watch = AppState.addEventListener('change', (state) => {
      if (state === 'active') void finishButtons();
    });
    return () => watch.remove();
  }, []);

  return null;
}

function RootLayoutNav() {
  return (
    // Every screen is dark, so the app ignores the phone's light mode.
    <ThemeProvider value={DarkTheme}>
      <StatusBar style="light" />
      {/* Every screen draws its own header. */}
      <Stack screenOptions={{ headerShown: false }} />
      {Platform.OS !== 'web' && <AlertTaps />}
    </ThemeProvider>
  );
}

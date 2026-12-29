import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import 'react-native-reanimated';
import './global.css';

import { AppLock } from '@/components/app-lock';
import { CallHost } from '@/components/call-screen';
import { SheetHost } from '@/components/sheet';
import { Shortcuts } from '@/components/shortcuts';
import { useOpenAlert } from '@/components/use-open-alert';
import { opensApp } from '@/lib/alert-buttons';
import { type AlertData } from '@/lib/alert-route';
import { COLORS } from '@/lib/colors';
import { finishButtons } from '@/lib/push';
import { SessionProvider, useSession } from './ctx';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Opening straight into a conversation or contact still leaves Today behind it.
  initialRouteName: '(app)',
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

/** Opens an alert tapped on the phone, and finishes any buttons pressed while the app was closed. */
function AlertTaps() {
  const openAlert = useOpenAlert();
  const { session, locations } = useSession();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!session || !response || !opensApp(response.actionIdentifier)) return;
    Notifications.clearLastNotificationResponse();
    openAlert(response.notification.request.content.data as AlertData, response.actionIdentifier);
  }, [session, response, locations]);

  useEffect(() => {
    const watch = AppState.addEventListener('change', (state) => {
      if (state === 'active') void finishButtons();
    });
    return () => watch.remove();
  }, []);

  return null;
}

const theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: COLORS.canvas, card: COLORS.surface, text: COLORS.ink, primary: COLORS.brand[500], border: COLORS.slate[200] },
};

function RootLayoutNav() {
  return (
    // The website has one light look, so the app ignores the phone's dark mode.
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ThemeProvider value={theme}>
      <StatusBar style="dark" />
      <AppLock>
        {/* Every screen draws its own header. */}
        <CallHost>
          <SheetHost>
            <Stack screenOptions={{ headerShown: false }} />
          </SheetHost>
        </CallHost>
      </AppLock>
      {Platform.OS !== 'web' && <AlertTaps />}
      {Platform.OS !== 'web' && <Shortcuts />}
    </ThemeProvider>
    </GestureHandlerRootView>
  );
}

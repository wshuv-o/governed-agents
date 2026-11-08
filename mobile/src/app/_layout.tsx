import * as Notifications from 'expo-notifications';
import { Stack, router } from 'expo-router';
import { useEffect, useRef } from 'react';

import { configureForegroundNotifications, registerForPush, runIdFrom } from '../push/notifications';
import { SessionProvider, useSession } from '../session/SessionContext';

configureForegroundNotifications();

function Routes() {
  const { loading, config, client } = useSession();
  const signedIn = config !== null;

  // Register this phone for push once per sign-in. Push is optional, so a failure is ignored.
  useEffect(() => {
    if (client) registerForPush(client).catch(() => undefined);
  }, [client]);

  // A tapped notification (also the one that launched the app) opens its run.
  const lastResponse = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const runId = runIdFrom(lastResponse ?? null);
    const key = lastResponse?.notification.request.identifier ?? null;
    if (!signedIn || !runId || handled.current === key) return;
    handled.current = key;
    router.push({ pathname: '/approvals/[id]', params: { id: runId } });
  }, [lastResponse, signedIn]);

  if (loading) return null;
  return (
    <Stack>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="index" options={{ title: 'Waiting for approval' }} />
        <Stack.Screen name="approvals/[id]" options={{ title: 'Review run' }} />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ title: 'Sign in' }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <Routes />
    </SessionProvider>
  );
}

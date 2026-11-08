// Push notifications: get this phone's Expo push token, register it with the
// API, and turn a tapped notification into the run id to open.
// The server sends only a run id and a generic title, so nothing sensitive
// shows on the lock screen; the app loads the details after it is opened.
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import type { ApiClient } from '../api/client';
import { clearPushToken, loadPushToken, savePushToken } from '../session/storage';

// Show a banner even when the app is open.
export function configureForegroundNotifications(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

// Returns the token, or null if push isn't possible here (simulator, web, no permission,
// or no EAS project id configured). The app works without push; you just pull to refresh.
export async function registerForPush(client: ApiClient): Promise<string | null> {
  if (Platform.OS === 'web' || !Device.isDevice) return null;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Approvals',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') {
    ({ status } = await Notifications.requestPermissionsAsync());
  }
  if (status !== 'granted') return null;

  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return null;

  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  await client.registerDevice(token);
  await savePushToken(token);
  return token;
}

export async function unregisterPush(client: ApiClient): Promise<void> {
  const token = await loadPushToken();
  if (!token) return;
  try {
    await client.unregisterDevice(token);
  } catch {
    // Signing out must still work when the server can't be reached.
  }
  await clearPushToken();
}

// Run ids are 32 hex characters. Anything else in a notification is ignored, so a
// crafted notification can't navigate the app somewhere unexpected.
export function runIdFrom(response: Notifications.NotificationResponse | null): string | null {
  const value = response?.notification.request.content.data?.run_id;
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value) ? value : null;
}

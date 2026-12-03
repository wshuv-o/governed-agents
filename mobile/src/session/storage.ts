// The API URL, operator key and identity live in the OS keychain/keystore via
// expo-secure-store. Never AsyncStorage: that is plain, unencrypted storage.
import * as SecureStore from 'expo-secure-store';

import type { Config } from '../api/client';

const CONFIG_KEY = 'governed-agents.config';
const PUSH_TOKEN_KEY = 'governed-agents.push-token';

// Readable only while the phone is unlocked, and never copied to a backup or a new phone.
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function loadConfig(): Promise<Config | null> {
  const raw = await SecureStore.getItemAsync(CONFIG_KEY, OPTIONS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Config;
    return parsed.baseUrl && parsed.apiKey && parsed.operator ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveConfig(config: Config): Promise<void> {
  await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(config), OPTIONS);
}

export async function clearConfig(): Promise<void> {
  await SecureStore.deleteItemAsync(CONFIG_KEY, OPTIONS);
}

// The push token is kept so sign-out can unregister this phone on the server.
export async function loadPushToken(): Promise<string | null> {
  return SecureStore.getItemAsync(PUSH_TOKEN_KEY, OPTIONS);
}

export async function savePushToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token, OPTIONS);
}

export async function clearPushToken(): Promise<void> {
  await SecureStore.deleteItemAsync(PUSH_TOKEN_KEY, OPTIONS);
}

// Plain http is accepted only for local development (a laptop on the same Wi-Fi).
export function validateBaseUrl(url: string, allowHttp: boolean): string | null {
  const trimmed = url.trim();
  if (/^https:\/\/[^\s/]+/.test(trimmed)) return null;
  if (allowHttp && /^http:\/\/[^\s/]+/.test(trimmed)) return null;
  return allowHttp ? 'Enter a URL starting with https:// or http://' : 'Enter a URL starting with https://';
}

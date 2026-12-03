// A local check that the phone's owner is holding it (Face ID, fingerprint or device passcode).
// This is not what the server trusts. The server trusts the single-use challenge
// that the app sends with the approval; see the README.
import * as LocalAuthentication from 'expo-local-authentication';

export type PresenceResult = { ok: true } | { ok: false; reason: string };

export async function confirmPresence(prompt: string): Promise<PresenceResult> {
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const enrolled = hasHardware && (await LocalAuthentication.isEnrolledAsync());
  if (!enrolled) {
    return { ok: false, reason: 'Set up Face ID, a fingerprint or a screen lock to approve write actions.' };
  }
  const result = await LocalAuthentication.authenticateAsync({ promptMessage: prompt });
  return result.success ? { ok: true } : { ok: false, reason: 'Approval cancelled.' };
}

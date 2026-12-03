# Governed Approvals (mobile)

A small Expo app for the human approval gate in governed-agents. It shows the runs waiting for approval, what each would change, and what the agent read first. You can approve or reject from the phone. Approving a write-tier run asks for biometrics and sends a single-use challenge. The server checks the challenge. See "Approvals on your phone" in the main README for the design.

## Layout

```
src/app/                 routes (Expo Router); each file only re-exports a screen
  _layout.tsx            session provider, sign-in guard, notification tap -> run screen
  index.tsx              the approvals list
  sign-in.tsx
  approvals/[id].tsx     one run
src/screens/             the three screens
src/api/client.ts        typed API client; every failure becomes an ApiError with a kind
src/session/             config in expo-secure-store, and the React context that holds it
src/push/notifications.ts  push token registration, and reading the run id from a tapped notification
src/approve/presence.ts  the biometric check (expo-local-authentication)
src/ui/                  a button and shared styles; no UI kit
__tests__/               Jest + React Native Testing Library
```

How errors are handled (`src/api/client.ts`):

| Status | Kind | What the app does |
|---|---|---|
| 401 | `unauthorized` | Clears the stored config and goes back to sign-in |
| 409, 412 | `changed` | "This run changed. Review it again." and reloads the run |
| 403 | `refused` | The challenge was missing, expired or already used. Try again |
| network error | `network` | "Could not reach the server" |

## Setup

You need Node and npm. Expo SDK 58 asks for Node 22.13 or newer. The checks below were run on Node 20.18 and all passed; npm does not block on the engines field by default.

```bash
cd mobile
npm install
npx expo start          # then open it in a development build on your phone
```

Start the API so the phone can reach it, for example `uvicorn governed_agents.api:app --host 0.0.0.0` with `OPERATOR_KEYS` set. On the sign-in screen, enter:

- **API URL**: `https://...`. Plain `http://` (such as your laptop's LAN address) is accepted only in development builds.
- **Operator email**: sent as `X-Operator` and recorded in the audit log.
- **Operator key**: one of `OPERATOR_KEYS`. It is checked against the server before it's saved.

### Push notifications

Push needs a real device, a development build, and an EAS project:

```bash
npx eas-cli@latest init                       # writes extra.eas.projectId into app.json
npx eas-cli@latest build --profile development   # sets up push credentials (APNs/FCM)
```

On the worker, set `EXPO_PUSH_ENABLED=true` (and `EXPO_ACCESS_TOKEN` if you turned on Expo's enhanced push security). Without a project ID the app skips push registration. Everything else still works; you pull to refresh.

A notification carries only "Approval needed" and the run id. The app checks that the id looks like a run id (32 hex characters) before it opens anything.

## Checks

```bash
npx tsc --noEmit
npm test                                 # 24 tests
npx expo export --platform web           # bundles; web isn't a target (no secure store there)
npx expo-doctor
```

## Not verified

- The app hasn't run on a phone or an emulator. The tests mock the native modules (local authentication, router, session), so the real Face ID prompt, keychain and push delivery are untested.
- `LICENSE` (MIT) came with the `create-expo-app` template.

// Holds the signed-in config and an API client built from it.
// Screens call `handleError` so a 401 anywhere sends the operator back to sign-in.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { ApiError, createClient, userMessage, type ApiClient, type Config } from '../api/client';
import { unregisterPush } from '../push/notifications';
import { clearConfig, loadConfig, saveConfig } from './storage';

type Session = {
  loading: boolean;
  config: Config | null;
  client: ApiClient | null;
  signIn: (config: Config) => Promise<void>;
  signOut: () => Promise<void>;
  // Returns a message to show. Signs out first if the key was rejected.
  handleError: (error: unknown) => Promise<string>;
};

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<Config | null>(null);

  useEffect(() => {
    loadConfig()
      .then(setConfig)
      .finally(() => setLoading(false));
  }, []);

  const client = useMemo(() => (config ? createClient(config) : null), [config]);

  const signIn = useCallback(async (next: Config) => {
    await createClient(next).pendingApprovals(); // proves the URL and key work before saving them
    await saveConfig(next);
    setConfig(next);
  }, []);

  const signOut = useCallback(async () => {
    if (client) await unregisterPush(client); // best effort: stop pushes to this phone
    await clearConfig();
    setConfig(null);
  }, [client]);

  const handleError = useCallback(
    async (error: unknown) => {
      if (error instanceof ApiError && error.kind === 'unauthorized') {
        await clearConfig(); // the key is no longer valid, so there is nothing to unregister with
        setConfig(null);
      }
      return userMessage(error);
    },
    [],
  );

  const value = useMemo(
    () => ({ loading, config, client, signIn, signOut, handleError }),
    [loading, config, client, signIn, signOut, handleError],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside SessionProvider');
  return session;
}

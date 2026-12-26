import { createContext, useContext, type ReactNode } from 'react';

const ServerUrlContext = createContext<string | null>(null);

export function ServerUrlProvider({
  value,
  children,
}: {
  value: string | null;
  children: ReactNode;
}) {
  return <ServerUrlContext.Provider value={value}>{children}</ServerUrlContext.Provider>;
}

/**
 * Lightweight subscription for `serverUrl` so memoized UI components such as
 * `RelayAvatar` never re-render when unrelated WebSocket ping/diagnostics state
 * updates inside `RelayProvider`.
 */
export function useServerUrl(): string | null {
  return useContext(ServerUrlContext);
}

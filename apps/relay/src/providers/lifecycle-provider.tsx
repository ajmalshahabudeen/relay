import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import { createRuntimeLifecyclePlatform } from '@/calls/runtime-adapters';
import {
  AppLifecycleManager,
  type AppLifecycleState,
  type LifecycleSnapshot,
  type LifecycleSubsystem,
} from '@/lib/lifecycle';

export type LifecycleContextValue = {
  manager: AppLifecycleManager;
  snapshot: LifecycleSnapshot;
  state: AppLifecycleState;
  epoch: number;
  isForeground: boolean;
  isOnline: boolean;
  isInCall: boolean;
  isSuspended: boolean;
  markBootstrapped: () => void;
  setAuthenticated: (authenticated: boolean, sessionKey?: string | null) => void;
  setLocked: (locked: boolean) => void;
  setInCall: (inCall: boolean) => void;
  setWsConnected: (connected: boolean) => void;
  beginLogout: () => Promise<void>;
  completeLogout: () => void;
  registerSubsystem: (subsystem: LifecycleSubsystem) => () => void;
};

const LifecycleContext = createContext<LifecycleContextValue | null>(null);

export type LifecycleProviderProps = {
  children: React.ReactNode;
  manager?: AppLifecycleManager;
  backgroundGraceMs?: number;
  tickIntervalMs?: number;
  onError?: (subsystemName: string, hook: string, error: unknown) => void;
};

export function LifecycleProvider({
  children,
  manager: injectedManager,
  backgroundGraceMs,
  tickIntervalMs,
  onError,
}: LifecycleProviderProps) {
  const [ownedManager] = useState<AppLifecycleManager | null>(() =>
    injectedManager
      ? null
      : new AppLifecycleManager({
          backgroundGraceMs,
          tickIntervalMs,
          onError,
        })
  );
  const manager = injectedManager ?? ownedManager!;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!injectedManager) {
        const platform = await createRuntimeLifecyclePlatform();
        if (!cancelled) {
          manager.attachPlatform(platform);
        }
      }
      if (!cancelled) {
        await manager.start();
      }
    })();

    return () => {
      cancelled = true;
      if (!injectedManager) {
        void manager.destroy();
      }
    };
  }, [injectedManager, manager]);

  const snapshot = useSyncExternalStore(
    manager.subscribe,
    manager.getSnapshot,
    manager.getSnapshot
  );

  const markBootstrapped = useCallback(() => manager.markBootstrapped(), [manager]);
  const setAuthenticated = useCallback(
    (authenticated: boolean, sessionKey?: string | null) =>
      manager.setAuthenticated(authenticated, sessionKey),
    [manager]
  );
  const setLocked = useCallback((locked: boolean) => manager.setLocked(locked), [manager]);
  const setInCall = useCallback((inCall: boolean) => manager.setInCall(inCall), [manager]);
  const setWsConnected = useCallback(
    (connected: boolean) => manager.setWsConnected(connected),
    [manager]
  );
  const beginLogout = useCallback(() => manager.beginLogout(), [manager]);
  const completeLogout = useCallback(() => manager.completeLogout(), [manager]);
  const registerSubsystem = useCallback(
    (subsystem: LifecycleSubsystem) => manager.register(subsystem),
    [manager]
  );

  const value = useMemo<LifecycleContextValue>(() => {
    const isSuspended = snapshot.state === 'suspended';
    const isForeground =
      snapshot.state === 'foreground_online' ||
      snapshot.state === 'foreground_connecting' ||
      snapshot.state === 'foreground_offline' ||
      snapshot.state === 'in_call' ||
      snapshot.state === 'locked';
    return {
      manager,
      snapshot,
      state: snapshot.state,
      epoch: snapshot.epoch,
      isForeground,
      isOnline: snapshot.network.isConnected,
      isInCall: snapshot.inCall,
      isSuspended,
      markBootstrapped,
      setAuthenticated,
      setLocked,
      setInCall,
      setWsConnected,
      beginLogout,
      completeLogout,
      registerSubsystem,
    };
  }, [
    manager,
    snapshot,
    markBootstrapped,
    setAuthenticated,
    setLocked,
    setInCall,
    setWsConnected,
    beginLogout,
    completeLogout,
    registerSubsystem,
  ]);

  return <LifecycleContext.Provider value={value}>{children}</LifecycleContext.Provider>;
}

export function useAppLifecycle(): LifecycleContextValue {
  const ctx = useContext(LifecycleContext);
  if (!ctx) {
    throw new Error('useAppLifecycle must be used within LifecycleProvider');
  }
  return ctx;
}

export function useLifecycleManager(): AppLifecycleManager {
  return useAppLifecycle().manager;
}

export function useLifecycleState(): AppLifecycleState {
  return useAppLifecycle().state;
}

import type { ComponentRef, ReactNode, RefObject } from 'react';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

export type BlurTargetHandle = ComponentRef<typeof View> | null;

type BlurTargetContextValue = {
  /** Shared fallback ref for single-target screens. */
  defaultRef: RefObject<BlurTargetHandle>;
  /** Registers a tab screen's BlurTargetView ref under its route name. */
  registerTabTarget: (tabName: string, ref: RefObject<BlurTargetHandle>) => void;
  /** Returns the BlurTargetView ref for the active tab route name. */
  getTabTarget: (tabName: string) => RefObject<BlurTargetHandle> | undefined;
};

const BlurTargetContext = createContext<BlurTargetContextValue | null>(null);

export function BlurTargetProvider({ children }: { children: ReactNode }) {
  const defaultRef = useRef<BlurTargetHandle>(null);
  const tabMapRef = useRef<Map<string, RefObject<BlurTargetHandle>>>(new Map());
  const [, setVersion] = useState(0);

  const registerTabTarget = useCallback((tabName: string, ref: RefObject<BlurTargetHandle>) => {
    if (tabMapRef.current.get(tabName) !== ref) {
      tabMapRef.current.set(tabName, ref);
      setVersion((v) => v + 1);
    }
  }, []);

  const getTabTarget = useCallback((tabName: string) => {
    return tabMapRef.current.get(tabName);
  }, []);

  const value = useMemo<BlurTargetContextValue>(
    () => ({ defaultRef, registerTabTarget, getTabTarget }),
    [getTabTarget, registerTabTarget]
  );

  return <BlurTargetContext.Provider value={value}>{children}</BlurTargetContext.Provider>;
}

export function useBlurTargetRef(): RefObject<BlurTargetHandle> | null {
  return useContext(BlurTargetContext)?.defaultRef ?? null;
}

export function useTabBlurTarget(tabName: string): RefObject<BlurTargetHandle> | undefined {
  const ctx = useContext(BlurTargetContext);
  return ctx?.getTabTarget(tabName);
}

export function useRegisterTabBlurTarget(tabName: string): RefObject<BlurTargetHandle> {
  const ref = useRef<BlurTargetHandle>(null);
  const ctx = useContext(BlurTargetContext);
  if (ctx) {
    // Stable ref registration without triggering unnecessary re-renders during unmount.
    const existing = ctx.getTabTarget(tabName);
    if (existing !== ref) {
      queueMicrotask(() => ctx.registerTabTarget(tabName, ref));
    }
  }
  return ref;
}

export const sharedFill = StyleSheet.create({
  flex: { flex: 1 },
});

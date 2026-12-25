import type { ComponentRef, ReactNode, RefObject } from 'react';
import { createContext, useContext, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

export type BlurTargetHandle = ComponentRef<typeof View> | null;

const BlurTargetContext = createContext<RefObject<BlurTargetHandle> | null>(null);

export function BlurTargetProvider({ children }: { children: ReactNode }) {
  const targetRef = useRef<BlurTargetHandle>(null);
  return (
    <BlurTargetContext.Provider value={targetRef}>
      {children}
    </BlurTargetContext.Provider>
  );
}

export function useBlurTargetRef(): RefObject<BlurTargetHandle> | null {
  return useContext(BlurTargetContext);
}

export const sharedFill = StyleSheet.create({
  flex: { flex: 1 },
});

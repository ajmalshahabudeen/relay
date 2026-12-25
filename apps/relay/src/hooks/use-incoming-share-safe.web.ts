import type { UseIncomingShareResult } from 'expo-sharing';

const noop = () => {};

const EMPTY_SHARE_RESULT: UseIncomingShareResult = {
  sharedPayloads: [],
  resolvedSharedPayloads: [],
  clearSharedPayloads: noop,
  isResolving: false,
  error: null,
  refreshSharePayloads: noop,
};

export function useIncomingShare(): UseIncomingShareResult {
  return EMPTY_SHARE_RESULT;
}

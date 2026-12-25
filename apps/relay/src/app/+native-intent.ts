import { deepLinkToInternalPath, parseRelayDeepLink } from '@/lib/deep-link';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const parsed = parseRelayDeepLink(path);
    const target = deepLinkToInternalPath(parsed);
    if (target) {
      return target;
    }
    return path;
  } catch {
    return '/';
  }
}

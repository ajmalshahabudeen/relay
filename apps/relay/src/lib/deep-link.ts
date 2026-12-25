import type { Href } from 'expo-router';

import { isValidUsername } from '@/lib/format';

export const RELAY_SCHEME = 'relay';
export const SHARE_HOSTNAME = 'expo-sharing';

export type ParsedDeepLink =
  | { kind: 'share' }
  | { kind: 'group-invite'; code: string; serverHint?: string }
  | { kind: 'user-invite'; username: string; serverHint?: string }
  | { kind: 'user-id-invite'; userId: string; serverHint?: string }
  | { kind: 'chat'; conversationId: string }
  | { kind: 'call'; callId: string }
  | { kind: 'unknown' };

const GROUP_CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
const SAFE_ID_RE = /^[A-Za-z0-9._-]{2,128}$/;

export function normalizeServerHint(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (!parsed.hostname) return undefined;
    const basePath =
      parsed.pathname && parsed.pathname !== '/'
        ? parsed.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
        : '';
    return `${parsed.origin}${basePath}`.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

export function buildGroupInviteLink(code: string): string {
  return `${RELAY_SCHEME}://invite/${encodeURIComponent(code.trim().toUpperCase())}`;
}

export function buildUserInviteLink(usernameOrId: string, byId = false): string {
  const clean = usernameOrId.trim().replace(/^@/, '');
  return byId
    ? `${RELAY_SCHEME}://id/${encodeURIComponent(clean)}`
    : `${RELAY_SCHEME}://user/${encodeURIComponent(clean.toLowerCase())}`;
}

function splitPathSegments(pathname: string): string[] {
  return pathname
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg).trim();
      } catch {
        return seg.trim();
      }
    })
    .filter(Boolean);
}

export function parseRelayDeepLink(rawUrl: string | null | undefined): ParsedDeepLink {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { kind: 'unknown' };
  }
  const input = rawUrl.trim();
  if (!input) {
    return { kind: 'unknown' };
  }

  let hostname = '';
  let pathname = '';
  let searchParams = new URLSearchParams();

  try {
    const parsed = input.includes('://')
      ? new URL(input)
      : new URL(input.startsWith('/') ? input : `/${input}`, `${RELAY_SCHEME}://app.local`);
    hostname = parsed.hostname.toLowerCase();
    pathname = parsed.pathname || '';
    searchParams = parsed.searchParams;

    // Handle Expo Go dev deep links: exp://192.168.1.5:8081/--/invite/ABCD1234
    if (parsed.protocol === 'exp:' || parsed.protocol === 'exps:') {
      const markerIdx = pathname.indexOf('/--/');
      if (markerIdx !== -1) {
        hostname = '';
        pathname = pathname.slice(markerIdx + 3);
      }
    }
  } catch {
    return { kind: 'unknown' };
  }

  const serverHint = normalizeServerHint(searchParams.get('server'));
  const rawSegments = splitPathSegments(pathname);

  // Incoming share intent from expo-sharing (relay://expo-sharing or /share or /handle-share)
  if (
    hostname === SHARE_HOSTNAME ||
    rawSegments[0]?.toLowerCase() === 'expo-sharing' ||
    rawSegments[0]?.toLowerCase() === 'share' ||
    rawSegments[0]?.toLowerCase() === 'handle-share'
  ) {
    return { kind: 'share' };
  }

  // Build unified token list so custom schemes like `relay://invite/CODE`
  // (where `invite` is parsed as hostname) and `https://host/invite/CODE`
  // both normalize to `['invite', 'CODE']`.
  const knownHostActions = new Set(['invite', 'join', 'user', 'u', 'id', 'chat', 'call']);
  const tokens = knownHostActions.has(hostname) ? [hostname, ...rawSegments] : rawSegments;
  const action = tokens[0]?.toLowerCase() ?? '';
  const arg = tokens[1] ?? '';

  if (action === 'invite' || action === 'join') {
    const rawCode = arg || searchParams.get('code') || '';
    const code = rawCode.trim().toUpperCase();
    if (GROUP_CODE_RE.test(code)) {
      return { kind: 'group-invite', code, serverHint };
    }
    const rawUser = searchParams.get('username')?.trim().replace(/^@/, '') || '';
    if (rawUser && isValidUsername(rawUser)) {
      return { kind: 'user-invite', username: rawUser.toLowerCase(), serverHint };
    }
    const rawId = searchParams.get('id')?.trim() || '';
    if (rawId && SAFE_ID_RE.test(rawId)) {
      return { kind: 'user-id-invite', userId: rawId, serverHint };
    }
    return { kind: 'unknown' };
  }

  if (action === 'user' || action === 'u') {
    const rawUser = (arg || searchParams.get('username') || '').trim().replace(/^@/, '');
    if (rawUser && isValidUsername(rawUser)) {
      return { kind: 'user-invite', username: rawUser.toLowerCase(), serverHint };
    }
    return { kind: 'unknown' };
  }

  if (action === 'id') {
    const rawId = (arg || searchParams.get('id') || '').trim();
    if (rawId && SAFE_ID_RE.test(rawId)) {
      return { kind: 'user-id-invite', userId: rawId, serverHint };
    }
    return { kind: 'unknown' };
  }

  if (action === 'chat') {
    const rawConvId = (arg || searchParams.get('id') || '').trim();
    if (rawConvId && SAFE_ID_RE.test(rawConvId)) {
      return { kind: 'chat', conversationId: rawConvId };
    }
    return { kind: 'unknown' };
  }

  if (action === 'call') {
    const rawCallId = (arg || searchParams.get('id') || '').trim();
    if (rawCallId && SAFE_ID_RE.test(rawCallId)) {
      return { kind: 'call', callId: rawCallId };
    }
    return { kind: 'unknown' };
  }

  return { kind: 'unknown' };
}

export function deepLinkToInternalPath(parsed: ParsedDeepLink): string | null {
  switch (parsed.kind) {
    case 'share':
      return '/share';
    case 'group-invite': {
      const qs = new URLSearchParams({ type: 'group', code: parsed.code });
      if (parsed.serverHint) qs.set('server', parsed.serverHint);
      return `/invite?${qs.toString()}`;
    }
    case 'user-invite': {
      const qs = new URLSearchParams({ type: 'user', username: parsed.username });
      if (parsed.serverHint) qs.set('server', parsed.serverHint);
      return `/invite?${qs.toString()}`;
    }
    case 'user-id-invite': {
      const qs = new URLSearchParams({ type: 'userId', id: parsed.userId });
      if (parsed.serverHint) qs.set('server', parsed.serverHint);
      return `/invite?${qs.toString()}`;
    }
    case 'chat':
      return `/chat/${encodeURIComponent(parsed.conversationId)}`;
    case 'call':
      return `/call/${encodeURIComponent(parsed.callId)}`;
    default:
      return null;
  }
}

export function deepLinkToInternalHref(parsed: ParsedDeepLink): Href | null {
  switch (parsed.kind) {
    case 'share':
      return '/share';
    case 'group-invite':
      return {
        pathname: '/invite',
        params: parsed.serverHint
          ? { type: 'group', code: parsed.code, server: parsed.serverHint }
          : { type: 'group', code: parsed.code },
      };
    case 'user-invite':
      return {
        pathname: '/invite',
        params: parsed.serverHint
          ? { type: 'user', username: parsed.username, server: parsed.serverHint }
          : { type: 'user', username: parsed.username },
      };
    case 'user-id-invite':
      return {
        pathname: '/invite',
        params: parsed.serverHint
          ? { type: 'userId', id: parsed.userId, server: parsed.serverHint }
          : { type: 'userId', id: parsed.userId },
      };
    case 'chat':
      return { pathname: '/chat/[id]', params: { id: parsed.conversationId } };
    case 'call':
      return { pathname: '/call/[id]', params: { id: parsed.callId } };
    default:
      return null;
  }
}

// Module-level pending route store so unauthenticated invite links and incoming
// shares survive redirecting through `/welcome` during sign-in or setup.
let pendingRoute: Href | null = null;

export function setPendingDeepLink(href: Href | null): void {
  pendingRoute = href;
}

export function consumePendingDeepLink(): Href | null {
  const next = pendingRoute;
  pendingRoute = null;
  return next;
}

export function peekPendingDeepLink(): Href | null {
  return pendingRoute;
}

export function isDeferredDeepLinkSegment(segment: string | undefined): boolean {
  return (
    segment === 'invite' ||
    segment === 'join' ||
    segment === 'user' ||
    segment === 'u' ||
    segment === 'id' ||
    segment === 'share' ||
    segment === 'chat' ||
    segment === 'call'
  );
}

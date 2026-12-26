import { Platform } from 'react-native';

import type { CallItem, CallStatus, ChatMessage, MessageKind } from '@/types/relay';
import { getCachedDeviceId, getOrCreateDeviceId } from './secure-storage';
import { normalizeServerUrl } from './server-scanner';

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number;
      error: string;
      retryAfter?: string | null;
      code?: string;
    };

export class RelayApiError extends Error {
  readonly status: number;
  readonly retryAfter?: string | null;
  readonly code?: string;

  constructor(
    message: string,
    options: { status: number; retryAfter?: string | null; code?: string }
  ) {
    super(message);
    this.name = 'RelayApiError';
    this.status = options.status;
    this.retryAfter = options.retryAfter ?? null;
    this.code = options.code;
  }
}

export type UnauthorizedHandler = (info: {
  status: number;
  path: string;
}) => void | Promise<void>;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let unauthorizedInFlight: Promise<void> | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

function triggerUnauthorizedHandler(status: number, path: string): void {
  if (!unauthorizedHandler || unauthorizedInFlight) return;
  unauthorizedInFlight = Promise.resolve(unauthorizedHandler({ status, path }))
    .catch(() => {})
    .finally(() => {
      unauthorizedInFlight = null;
    });
}

async function resolveDeviceHeader(explicit?: string | null): Promise<string | null> {
  if (explicit && explicit.trim()) return explicit.trim();
  const cached = getCachedDeviceId();
  if (cached) return cached;
  try {
    return await getOrCreateDeviceId();
  } catch {
    return null;
  }
}

export async function relayFetch<T = unknown>(
  serverUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    timeoutMs?: number;
    deviceId?: string | null;
    signal?: AbortSignal;
    skipUnauthorizedHook?: boolean;
  } = {}
): Promise<ApiResult<T>> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    return { ok: false, status: 0, error: 'Server address is not configured.' };
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${base}${normalizedPath}`;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12000);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'x-relay-client': 'mobile',
  };
  if (Platform.OS !== 'web') {
    headers['expo-origin'] = 'relay://';
  }
  const deviceId = await resolveDeviceHeader(options.deviceId);
  if (deviceId) {
    headers['X-Relay-Device-Id'] = deviceId;
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
      signal: controller.signal,
    });

    const retryAfter = response.headers?.get?.('retry-after') ?? null;
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const obj =
        typeof parsed === 'object' && parsed !== null
          ? (parsed as { error?: unknown; message?: unknown; detail?: unknown; code?: unknown })
          : null;
      const message = obj
        ? String(obj.error || obj.message || obj.detail || `Request failed (${response.status})`)
        : String(parsed || `Request failed (${response.status})`);
      const code = obj && typeof obj.code === 'string' ? obj.code : undefined;

      if (response.status === 401 && options.token && !options.skipUnauthorizedHook) {
        triggerUnauthorizedHandler(response.status, normalizedPath);
      }

      return {
        ok: false,
        status: response.status,
        error: message,
        retryAfter,
        code,
      };
    }

    return { ok: true, status: response.status, data: parsed as T };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      error: isAbort
        ? 'Connection timed out. Check your private network and server address.'
        : 'Unable to reach Relay server.',
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}

export function toRelayApiError(res: Extract<ApiResult<unknown>, { ok: false }>): RelayApiError {
  return new RelayApiError(res.error, {
    status: res.status,
    retryAfter: res.retryAfter,
    code: res.code,
  });
}

export type TurnCredentialsResponse = {
  urls: string[];
  username: string | null;
  credential: string | null;
  ttlSeconds: number;
  expiresAt?: string;
  realm?: string | null;
  configured: boolean;
};

export async function relayFetchTurnCredentials(
  serverUrl: string,
  token: string,
  deviceId?: string | null
): Promise<ApiResult<TurnCredentialsResponse>> {
  const qs = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
  return relayFetch<TurnCredentialsResponse>(
    serverUrl,
    `/api/client/calls/turn-credentials${qs}`,
    { token, deviceId }
  );
}

export type SyncCallRecordPayload = {
  id?: string;
  conversationId?: string | null;
  calleeId: string;
  kind: 'voice' | 'video';
  status: CallStatus;
  durationSec?: number;
  stateVersion?: number;
  acceptedByDeviceId?: string | null;
  answeredAt?: string | null;
  endReason?: string | null;
  deviceId?: string | null;
};

export async function relaySyncCallRecord(
  serverUrl: string,
  token: string,
  payload: SyncCallRecordPayload
): Promise<ApiResult<{ call?: CallItem; ok?: boolean }>> {
  return relayFetch<{ call?: CallItem; ok?: boolean }>(serverUrl, '/api/client/calls', {
    method: 'POST',
    token,
    body: {
      id: payload.id,
      conversationId: payload.conversationId ?? null,
      calleeId: payload.calleeId,
      kind: payload.kind,
      status: payload.status,
      durationSec: payload.durationSec ?? 0,
      stateVersion: payload.stateVersion,
      acceptedByDeviceId: payload.acceptedByDeviceId,
      answeredAt: payload.answeredAt,
      endReason: payload.endReason,
      deviceId: payload.deviceId ?? undefined,
    },
    deviceId: payload.deviceId,
  });
}

export async function relayFetchCallRecord(
  serverUrl: string,
  token: string,
  callId: string
): Promise<ApiResult<{ call: (CallItem & { stateVersion?: number; acceptedByDeviceId?: string | null; ringExpiresAt?: string | null; answeredAt?: string | null; endReason?: string | null }) | null }>> {
  const res = await relayFetch<{
    calls: (CallItem & {
      stateVersion?: number;
      acceptedByDeviceId?: string | null;
      ringExpiresAt?: string | null;
      answeredAt?: string | null;
      endReason?: string | null;
    })[];
  }>(serverUrl, '/api/client/calls', { token, timeoutMs: 7000 });
  if (!res.ok) return res;
  const match = (res.data.calls ?? []).find((c) => c.id === callId) ?? null;
  return { ok: true, status: res.status, data: { call: match } };
}

export type SyncEventsResponse = {
  events: {
    seq: string;
    eventId?: string;
    schemaVersion?: number;
    type: string;
    conversationId: string;
    messageId?: string | null;
    actorId?: string | null;
    payload: Record<string, unknown>;
    createdAt?: string;
  }[];
  nextCursor: string;
  highWaterSeq?: string;
  cursorExpired?: boolean;
  hasMore: boolean;
};

export async function relaySyncEvents(
  serverUrl: string,
  token: string,
  afterSeq: string,
  options: { limit?: number; deviceId?: string | null; signal?: AbortSignal } = {}
): Promise<ApiResult<SyncEventsResponse>> {
  const params = new URLSearchParams({
    afterSeq: afterSeq || '0',
    limit: String(Math.max(1, Math.min(200, options.limit ?? 100))),
  });
  const devId = await resolveDeviceHeader(options.deviceId);
  if (devId) params.set('deviceId', devId);
  return relayFetch<SyncEventsResponse>(
    serverUrl,
    `/api/client/sync?${params.toString()}`,
    { token, deviceId: devId, signal: options.signal }
  );
}

export async function relaySendReceipt(
  serverUrl: string,
  token: string,
  payload: {
    conversationId: string;
    messageIds: string[];
    status: 'delivered' | 'read' | 'played';
    deviceId?: string | null;
  }
): Promise<ApiResult<{ ok: boolean; count?: number }>> {
  return relayFetch<{ ok: boolean; count?: number }>(serverUrl, '/api/client/receipts', {
    method: 'POST',
    token,
    deviceId: payload.deviceId,
    body: {
      conversationId: payload.conversationId,
      messageIds: payload.messageIds,
      kind: payload.status,
    },
  });
}

export async function relayMarkStatusViewed(
  serverUrl: string,
  token: string,
  statusId: string
): Promise<ApiResult<{ ok?: boolean }>> {
  return relayFetch<{ ok?: boolean }>(serverUrl, '/api/client/status', {
    method: 'POST',
    token,
    body: { viewStatusId: statusId },
  });
}

export async function relaySendHeartbeat(
  serverUrl: string,
  token: string
): Promise<ApiResult<{ ok?: boolean }>> {
  return relayFetch<{ ok?: boolean }>(serverUrl, '/api/client/media/heartbeat', {
    method: 'POST',
    token,
    timeoutMs: 8000,
  });
}

export async function relaySendMessage(
  serverUrl: string,
  token: string,
  conversationId: string,
  payload: {
    id: string;
    clientMessageId?: string;
    senderDeviceId?: string;
    kind: MessageKind;
    body: string;
    replyToId?: string | null;
    forwardedFromId?: string | null;
    attachmentJson?: string | null;
    pollJson?: string | null;
    viewOnce?: boolean;
  },
  options: { signal?: AbortSignal } = {}
): Promise<ApiResult<{ message: ChatMessage | Record<string, unknown> }>> {
  const deviceId = await resolveDeviceHeader(payload.senderDeviceId);
  return relayFetch<{ message: ChatMessage | Record<string, unknown> }>(
    serverUrl,
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      token,
      deviceId,
      signal: options.signal,
      body: {
        ...payload,
        clientMessageId: payload.clientMessageId ?? payload.id,
        senderDeviceId: payload.senderDeviceId ?? deviceId ?? undefined,
      },
    }
  );
}

export function extractAuthToken(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.token === 'string' && obj.token.length > 0) return obj.token;
  const session = obj.session as Record<string, unknown> | undefined;
  if (session && typeof session.token === 'string' && session.token.length > 0) {
    return session.token;
  }
  return null;
}

export function getWsUrlCandidates(
  serverUrl: string,
  wsPort = 38491,
  override?: string | null,
  allowInsecureFallback = Platform.OS !== 'web'
): string[] {
  const candidates = new Set<string>();
  if (override && override.trim()) {
    candidates.add(override.trim().replace(/\/+$/, ''));
  }

  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return [...candidates];

  try {
    const parsed = new URL(normalized);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath =
      parsed.pathname && parsed.pathname !== '/'
        ? parsed.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
        : '';

    const isReverseProxied =
      parsed.protocol === 'https:' ||
      basePath.length > 0 ||
      parsed.port === '' ||
      parsed.port === '80' ||
      parsed.port === '443';

    if (isReverseProxied) {
      // 1. Primary: reverse proxy / Tailscale Serve path (e.g. wss://zoro.perch-krait.ts.net/relay/ws)
      candidates.add(`${wsProto}//${parsed.host}${basePath}/ws`);
      // 2. Direct TLS backend port if exposed alongside web
      candidates.add(`${wsProto}//${parsed.hostname}:${wsPort}/ws`);
      // 3. On native apps (no browser mixed-content block), allow plain ws:// directly on wsPort
      //    (useful on Tailscale WireGuard networks when only the web subpath is proxied).
      if (allowInsecureFallback && wsProto === 'wss:') {
        candidates.add(`ws://${parsed.hostname}:${wsPort}/ws`);
      }
      // 4. Last resort: root /ws on the same host (avoid hitting an unrelated app at / first)
      if (basePath) {
        candidates.add(`${wsProto}//${parsed.host}/ws`);
      }
    } else {
      // Direct LAN dual-port setup (e.g. http://192.168.1.42:38490 → ws://192.168.1.42:38491/ws)
      candidates.add(`${wsProto}//${parsed.hostname}:${wsPort}/ws`);
      candidates.add(`${wsProto}//${parsed.host}/ws`);
    }
  } catch {
    // Ignore malformed serverUrl.
  }

  return [...candidates];
}

export function deriveWsBaseUrl(serverUrl: string, wsPort = 38491, override?: string | null): string {
  return getWsUrlCandidates(serverUrl, wsPort, override)[0] ?? '';
}

export function resolveAvatarUrl(
  serverUrl: string | null | undefined,
  image: string | null | undefined
): string | null {
  const raw = (image ?? '').trim();
  if (!raw) return null;
  if (
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw.startsWith('file://') ||
    raw.startsWith('content://') ||
    raw.startsWith('data:') ||
    raw.startsWith('blob:')
  ) {
    return raw;
  }
  if (!serverUrl) return null;
  const base = normalizeServerUrl(serverUrl);
  if (!base) return null;
  return `${base}${raw.startsWith('/') ? raw : `/${raw}`}`;
}

export async function relayUploadAvatar<T = unknown>(
  serverUrl: string,
  token: string,
  asset: { uri: string; fileName?: string | null; mimeType?: string | null }
): Promise<ApiResult<T>> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    return { ok: false, status: 0, error: 'Server address is not configured.' };
  }

  const url = `${base}/api/client/me/avatar`;
  const mimeType = asset.mimeType || 'image/jpeg';
  const ext = mimeType.includes('png')
    ? 'png'
    : mimeType.includes('webp')
      ? 'webp'
      : mimeType.includes('gif')
        ? 'gif'
        : 'jpg';
  const fileName = asset.fileName || `avatar-${Date.now()}.${ext}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'x-relay-client': 'mobile',
    Authorization: `Bearer ${token}`,
  };
  if (Platform.OS !== 'web') {
    headers['expo-origin'] = 'relay://';
  }
  const deviceId = await resolveDeviceHeader();
  if (deviceId) {
    headers['X-Relay-Device-Id'] = deviceId;
  }

  const form = new FormData();
  try {
    if (Platform.OS === 'web') {
      const localRes = await fetch(asset.uri);
      const blob = await localRes.blob();
      form.append('file', blob, fileName);
    } else {
      form.append('file', {
        uri: asset.uri,
        name: fileName,
        type: mimeType,
      } as unknown as Blob);
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: form,
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
    });

    const retryAfter = response.headers?.get?.('retry-after') ?? null;
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const message =
        typeof parsed === 'object' && parsed !== null
          ? String(
              (parsed as { error?: unknown; message?: unknown; detail?: unknown }).error ||
                (parsed as { error?: unknown; message?: unknown; detail?: unknown }).message ||
                (parsed as { error?: unknown; message?: unknown; detail?: unknown }).detail ||
                `Upload failed (${response.status})`
            )
          : String(parsed || `Upload failed (${response.status})`);
      if (response.status === 401 && !unauthorizedInFlight) {
        triggerUnauthorizedHandler(response.status, '/api/client/me/avatar');
      }
      return { ok: false, status: response.status, error: message, retryAfter };
    }

    return { ok: true, status: response.status, data: parsed as T };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Unable to upload profile photo right now.',
      code: 'NETWORK_ERROR',
    };
  }
}

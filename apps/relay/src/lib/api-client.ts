import { Platform } from 'react-native';

import { normalizeServerUrl } from './server-scanner';

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string };

export async function relayFetch<T = unknown>(
  serverUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<ApiResult<T>> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    return { ok: false, status: 0, error: 'Server address is not configured.' };
  }

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12000);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'x-relay-client': 'mobile',
  };
  if (Platform.OS !== 'web') {
    headers['expo-origin'] = 'relay://';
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
                `Request failed (${response.status})`
            )
          : String(parsed || `Request failed (${response.status})`);
      return { ok: false, status: response.status, error: message };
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
    };
  } finally {
    clearTimeout(timer);
  }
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
  override?: string | null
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
      // Primary: reverse proxy / Tailscale Serve path (e.g. wss://zoro.perch-krait.ts.net/relay/ws)
      candidates.add(`${wsProto}//${parsed.host}${basePath}/ws`);
      if (basePath) {
        candidates.add(`${wsProto}//${parsed.host}/ws`);
      }
      // Fallback: direct backend port if exposed alongside web
      candidates.add(`${wsProto}//${parsed.hostname}:${wsPort}/ws`);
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

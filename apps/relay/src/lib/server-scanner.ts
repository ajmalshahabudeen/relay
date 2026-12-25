import * as Network from 'expo-network';
import { Platform } from 'react-native';

import type { DiscoveredServer } from '@/types/relay';

export const DEFAULT_SERVER_PORT = 38490;
export const DEFAULT_WS_PORT = 38491;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isPrivateIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isTailscaleIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 100 && b >= 64 && b <= 127;
}

function isLocalOrIpHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) {
    return true;
  }
  return IPV4_RE.test(host) || host.includes(':');
}

function cleanBasePath(pathname: string): string {
  if (!pathname || pathname === '/') return '';
  let normalized = pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  // Strip accidental pasted health endpoint suffixes while keeping reverse-proxy subpaths like /relay.
  normalized = normalized.replace(/\/api\/(health|ready)$/i, '');
  return normalized === '/' ? '' : normalized;
}

export function formatServerDisplay(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

/**
 * Normalizes a Relay server URL while preserving HTTPS, custom ports, and reverse-proxy
 * subpaths (e.g. `https://zoro.perch-krait.ts.net/relay`).
 *
 * Scheme rules when omitted:
 * - Public hostnames (e.g. `zoro.perch-krait.ts.net/relay`, `relay.example.com`) default to `https://` with no forced port.
 * - Localhost, `.local`, private LAN IPs, and Tailscale `100.64.0.0/10` IPs default to `http://` (adding `:38490` only when no port and no subpath are given).
 */
export function normalizeServerUrl(raw: string, defaultPort = DEFAULT_SERVER_PORT): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';

  const hasScheme = /^https?:\/\//i.test(trimmed);
  let withScheme = trimmed;
  if (!hasScheme) {
    const firstHost = trimmed.split('/')[0]?.split(':')[0] ?? '';
    const useHttp = isLocalOrIpHost(firstHost);
    withScheme = `${useHttp ? 'http' : 'https'}://${trimmed}`;
  }

  try {
    const parsed = new URL(withScheme);
    const basePath = cleanBasePath(parsed.pathname);
    const localOrIp = isLocalOrIpHost(parsed.hostname);

    if (
      !parsed.port &&
      parsed.protocol === 'http:' &&
      localOrIp &&
      !basePath
    ) {
      parsed.port = String(defaultPort);
    }
    return `${parsed.origin}${basePath}`.replace(/\/+$/, '');
  } catch {
    return withScheme.replace(/\/+$/, '');
  }
}

/**
 * Generates ordered probe candidates for manual entry so plain IPs, reverse-proxy URLs,
 * Tailscale Serve subpaths, and scheme-less domains all connect cleanly.
 */
export function buildServerCandidates(raw: string, defaultPort = DEFAULT_SERVER_PORT): string[] {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return [];

  const hasScheme = /^https?:\/\//i.test(trimmed);
  const withoutScheme = hasScheme ? trimmed.replace(/^https?:\/\//i, '') : trimmed;
  const hostPortPart = withoutScheme.split('/')[0] ?? '';
  const hasExplicitPort = /:\d{1,5}$/.test(hostPortPart) && !hostPortPart.endsWith(']');
  const candidates = new Set<string>();
  const primary = normalizeServerUrl(trimmed, defaultPort);
  if (primary) candidates.add(primary);

  try {
    const parsed = new URL(primary);
    const basePath = cleanBasePath(parsed.pathname);
    const hostOnly = parsed.hostname;
    const localOrIp = isLocalOrIpHost(hostOnly);

    if (!hasScheme && !hasExplicitPort) {
      if (localOrIp) {
        if (!basePath) {
          candidates.add(`http://${hostOnly}:${defaultPort}`);
        }
        candidates.add(`http://${hostOnly}${basePath}`);
        candidates.add(`https://${hostOnly}${basePath}`);
        if (basePath) {
          candidates.add(`http://${hostOnly}:${defaultPort}${basePath}`);
        }
      } else {
        candidates.add(`https://${hostOnly}${basePath}`);
        candidates.add(`http://${hostOnly}${basePath}`);
        if (!basePath) {
          candidates.add(`http://${hostOnly}:${defaultPort}`);
        }
      }
    } else if (parsed.protocol === 'http:' && !hasExplicitPort && localOrIp) {
      // Allow both reverse-proxied port 80 and direct default port on local/Tailscale IPs.
      candidates.add(`http://${hostOnly}:${defaultPort}${basePath}`);
      candidates.add(`http://${hostOnly}${basePath}`);
    } else if (!hasScheme && hasExplicitPort && parsed.port) {
      candidates.add(`http://${hostOnly}:${parsed.port}${basePath}`);
      candidates.add(`https://${hostOnly}:${parsed.port}${basePath}`);
    }
  } catch {
    // Keep primary candidate only.
  }

  return [...candidates].filter(Boolean);
}

export type ProbeResult =
  | { ok: true; server: DiscoveredServer }
  | { ok: false; url: string; reason: string; status?: number };

export async function probeRelayServerDetailed(
  rawUrl: string,
  timeoutMs = 2500,
  signal?: AbortSignal,
  preserveExact = false
): Promise<ProbeResult> {
  const normalized = preserveExact
    ? rawUrl.trim().replace(/\/+$/, '')
    : normalizeServerUrl(rawUrl, DEFAULT_SERVER_PORT);
  if (!normalized) {
    return { ok: false, url: '', reason: 'Enter a valid server address.' };
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const response = await fetch(`${normalized}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        url: normalized,
        status: response.status,
        reason:
          response.status === 404
            ? 'Reached the host, but no Relay server was found at that path.'
            : `Server responded with HTTP ${response.status}.`,
      };
    }
    const json = (await response.json().catch(() => null)) as {
      status?: string;
      service?: string;
      uptimeSeconds?: number;
    } | null;
    if (!json || json.service !== 'relay-server-web' || json.status !== 'ok') {
      return {
        ok: false,
        url: normalized,
        reason: 'The address responded, but it does not look like a Relay server.',
      };
    }
    const parsed = new URL(normalized);
    return {
      ok: true,
      server: {
        url: normalized,
        host: parsed.hostname,
        port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
        latencyMs: Math.max(1, Date.now() - started),
        service: json.service,
        status: 'ok',
        uptimeSeconds: json.uptimeSeconds,
      },
    };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      url: normalized,
      reason: aborted
        ? 'Connection timed out.'
        : 'Could not reach the server. Check your network and address.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function probeRelayServer(
  rawUrl: string,
  timeoutMs = 1200,
  signal?: AbortSignal
): Promise<DiscoveredServer | null> {
  const res = await probeRelayServerDetailed(rawUrl, timeoutMs, signal);
  return res.ok ? res.server : null;
}

export async function probeManualRelayServer(
  rawInput: string,
  timeoutMs = 8000
): Promise<ProbeResult> {
  const candidates = buildServerCandidates(rawInput, DEFAULT_SERVER_PORT);
  if (candidates.length === 0) {
    return { ok: false, url: '', reason: 'Enter a valid IP address or web URL.' };
  }

  let firstFailure: ProbeResult | null = null;
  for (const candidate of candidates) {
    const result = await probeRelayServerDetailed(candidate, timeoutMs, undefined, true);
    if (result.ok) {
      return result;
    }
    if (!firstFailure) {
      firstFailure = result;
    }
  }

  return firstFailure ?? {
    ok: false,
    url: candidates[0] ?? rawInput,
    reason: 'Could not reach the server.',
  };
}

export type ScanProgress = {
  phase: 'direct' | 'subnet' | 'done';
  subnetLabel: string | null;
  scanned: number;
  total: number;
  found: DiscoveredServer[];
  deviceIp: string | null;
};

export async function scanPrivateNetworkForRelay(options: {
  savedUrl?: string | null;
  subnetPrefix?: string | null;
  port?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ScanProgress) => void;
}): Promise<{ found: DiscoveredServer[]; deviceIp: string | null; subnetLabel: string | null }> {
  const port = options.port ?? DEFAULT_SERVER_PORT;
  const foundMap = new Map<string, DiscoveredServer>();
  const addFound = (srv: DiscoveredServer) => {
    if (!foundMap.has(srv.url)) {
      foundMap.set(srv.url, srv);
    }
  };

  let deviceIp: string | null = null;
  try {
    const ip = await Network.getIpAddressAsync();
    if (ip && ip !== '0.0.0.0' && isPrivateIpv4(ip)) {
      deviceIp = ip;
    }
  } catch {
    deviceIp = null;
  }

  // Phase 1: Instant direct probes (saved server, localhost, emulator host, web origin host).
  const directCandidates = new Set<string>();
  const savedNormalized = options.savedUrl ? normalizeServerUrl(options.savedUrl, port) : null;
  if (savedNormalized) {
    directCandidates.add(savedNormalized);
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    if (window.location.protocol === 'https:') {
      directCandidates.add(window.location.origin);
    } else {
      directCandidates.add(`${proto}//${window.location.hostname}:${port}`);
    }
  }
  directCandidates.add(`http://127.0.0.1:${port}`);
  directCandidates.add(`http://localhost:${port}`);
  if (Platform.OS === 'android') {
    directCandidates.add(`http://10.0.2.2:${port}`);
  }
  if (deviceIp && !isTailscaleIpv4(deviceIp)) {
    directCandidates.add(`http://${deviceIp}:${port}`);
  }

  const directList = [...directCandidates].filter(Boolean);
  let scanned = 0;

  // Determine local LAN /24 subnet candidates (skip Tailscale CGNAT space).
  const subnetPrefixes: string[] = [];
  if (options.subnetPrefix && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(options.subnetPrefix)) {
    subnetPrefixes.push(options.subnetPrefix);
  } else if (deviceIp && isPrivateIpv4(deviceIp)) {
    const parts = deviceIp.split('.');
    subnetPrefixes.push(`${parts[0]}.${parts[1]}.${parts[2]}`);
  }

  const subnetIps: string[] = [];
  for (const prefix of subnetPrefixes) {
    const priorityLastOctets = [1, 2, 10, 20, 42, 50, 100, 101, 150, 200, 254];
    const seen = new Set<number>();
    for (const o of priorityLastOctets) {
      seen.add(o);
      subnetIps.push(`http://${prefix}.${o}:${port}`);
    }
    for (let i = 1; i <= 254; i += 1) {
      if (!seen.has(i)) {
        subnetIps.push(`http://${prefix}.${i}:${port}`);
      }
    }
  }

  const subnetLabel = subnetPrefixes.length > 0 ? `${subnetPrefixes[0]}.0/24` : null;
  const total = directList.length + subnetIps.length;

  options.onProgress?.({
    phase: 'direct',
    subnetLabel,
    scanned,
    total,
    found: [],
    deviceIp,
  });

  const directResults = await Promise.all(
    directList.map((candidate) =>
      probeRelayServer(
        candidate,
        candidate === savedNormalized && candidate.startsWith('https://') ? 3500 : 1200,
        options.signal
      )
    )
  );
  scanned += directList.length;
  for (const res of directResults) {
    if (res) addFound(res);
  }

  options.onProgress?.({
    phase: subnetIps.length > 0 ? 'subnet' : 'done',
    subnetLabel,
    scanned,
    total,
    found: [...foundMap.values()].sort((a, b) => a.latencyMs - b.latencyMs),
    deviceIp,
  });

  if (foundMap.size > 0 && !options.subnetPrefix) {
    options.onProgress?.({
      phase: 'done',
      subnetLabel,
      scanned: total,
      total,
      found: [...foundMap.values()].sort((a, b) => a.latencyMs - b.latencyMs),
      deviceIp,
    });
    return {
      found: [...foundMap.values()].sort((a, b) => a.latencyMs - b.latencyMs),
      deviceIp,
      subnetLabel,
    };
  }

  // Phase 2: Batched parallel local LAN sweep.
  const BATCH_SIZE = 24;
  for (let i = 0; i < subnetIps.length; i += BATCH_SIZE) {
    if (options.signal?.aborted) break;
    const batch = subnetIps.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map((candidate) => probeRelayServer(candidate, 900, options.signal))
    );
    scanned += batch.length;
    for (const res of results) {
      if (res) addFound(res);
    }
    const sorted = [...foundMap.values()].sort((a, b) => a.latencyMs - b.latencyMs);
    options.onProgress?.({
      phase: 'subnet',
      subnetLabel,
      scanned,
      total,
      found: sorted,
      deviceIp,
    });
    if (sorted.length > 0 && i >= BATCH_SIZE) {
      break;
    }
  }

  const finalFound = [...foundMap.values()].sort((a, b) => a.latencyMs - b.latencyMs);
  options.onProgress?.({
    phase: 'done',
    subnetLabel,
    scanned: total,
    total,
    found: finalFound,
    deviceIp,
  });

  return { found: finalFound, deviceIp, subnetLabel };
}

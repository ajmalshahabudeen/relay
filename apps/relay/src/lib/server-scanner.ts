import * as Network from 'expo-network';
import { Platform } from 'react-native';

import type { DiscoveredServer } from '@/types/relay';

export const DEFAULT_SERVER_PORT = 38490;
export const DEFAULT_WS_PORT = 38491;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function normalizeServerUrl(raw: string, defaultPort = DEFAULT_SERVER_PORT): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (!parsed.port && (parsed.protocol === 'http:' || parsed.hostname === 'localhost' || IPV4_RE.test(parsed.hostname))) {
      parsed.port = String(defaultPort);
    }
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return withScheme;
  }
}

export async function probeRelayServer(
  rawUrl: string,
  timeoutMs = 1200,
  signal?: AbortSignal
): Promise<DiscoveredServer | null> {
  const normalized = normalizeServerUrl(rawUrl, DEFAULT_SERVER_PORT);
  if (!normalized) return null;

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
    if (!response.ok) return null;
    const json = (await response.json().catch(() => null)) as {
      status?: string;
      service?: string;
      uptimeSeconds?: number;
    } | null;
    if (!json || json.service !== 'relay-server-web' || json.status !== 'ok') {
      return null;
    }
    const parsed = new URL(normalized);
    return {
      url: normalized,
      host: parsed.hostname,
      port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : DEFAULT_SERVER_PORT)),
      latencyMs: Math.max(1, Date.now() - started),
      service: json.service,
      status: 'ok',
      uptimeSeconds: json.uptimeSeconds,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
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
  if (options.savedUrl) {
    directCandidates.add(normalizeServerUrl(options.savedUrl, port));
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    directCandidates.add(`http://${window.location.hostname}:${port}`);
  }
  directCandidates.add(`http://127.0.0.1:${port}`);
  directCandidates.add(`http://localhost:${port}`);
  if (Platform.OS === 'android') {
    directCandidates.add(`http://10.0.2.2:${port}`);
  }
  if (deviceIp) {
    directCandidates.add(`http://${deviceIp}:${port}`);
  }

  const directList = [...directCandidates].filter(Boolean);
  let scanned = 0;

  // Determine subnet candidates.
  const subnetPrefixes: string[] = [];
  if (options.subnetPrefix && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(options.subnetPrefix)) {
    subnetPrefixes.push(options.subnetPrefix);
  } else if (deviceIp) {
    const parts = deviceIp.split('.');
    subnetPrefixes.push(`${parts[0]}.${parts[1]}.${parts[2]}`);
  }

  const subnetIps: string[] = [];
  for (const prefix of subnetPrefixes) {
    // Prioritize common server addresses first (.1, .2, .10, .100, etc.), then full sweep.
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
    directList.map((candidate) => probeRelayServer(candidate, 1000, options.signal))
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

  // Skip slow full-subnet sweep only if direct hit was already found and no explicit subnet requested.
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

  // Phase 2: Batched parallel LAN sweep on port 38490.
  const BATCH_SIZE = 24;
  for (let i = 0; i < subnetIps.length; i += BATCH_SIZE) {
    if (options.signal?.aborted) break;
    const batch = subnetIps.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map((candidate) => probeRelayServer(candidate, 750, options.signal))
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
    // Stop early once we find a live Relay server during automatic initial discovery.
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

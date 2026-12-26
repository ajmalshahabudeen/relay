import { File, FileMode } from 'expo-file-system';
import { Platform } from 'react-native';

import { computeBytesSha256 } from './cipher';
import {
  buildRelayFileName,
  extensionFromMime,
  getIndexedLocalMedia,
  getLocalFileSize,
  getPartFileUri,
  localFileExists,
  mimeFromExtension,
  persistLocalMedia,
  recordIndexedLocalMedia,
  resolveTargetDir,
  savePartAtomically,
  type RelayMediaKind,
} from './relay-folders';
import { normalizeServerUrl } from './server-scanner';

export const DEFAULT_CHUNK_SIZE_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 800;
const MAX_RETRY_DELAY_MS = 15_000;
const MAX_IN_MEMORY_RANGE_RESUME_BYTES = 64 * 1024 * 1024; // 64 MiB

export type MediaTransferPhase =
  | 'hashing'
  | 'persisting'
  | 'ticket'
  | 'initializing'
  | 'transferring'
  | 'completing'
  | 'verifying'
  | 'acknowledging'
  | 'fallback'
  | 'done';

export type MediaTransferProgress = {
  phase: MediaTransferPhase;
  bytesTransferred: number;
  totalBytes: number;
  fraction: number;
  chunkIndex?: number;
  totalChunks?: number;
};

export type MediaTicket = {
  ticket: string;
  fileId: string;
  uploadId?: string;
  uploadUrl?: string;
  downloadUrl?: string;
  fallbackUploadUrl?: string;
  fallbackDownloadUrl?: string;
  statusUrl?: string;
  expiresAt?: string;
  chunkSizeBytes?: number;
  maxBytes?: number;
  sha256?: string;
  sizeBytes?: number;
  mimeType?: string;
  fileName?: string;
  headers?: Record<string, string>;
};

export type UploadTicketParams = {
  conversationId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  kind?: RelayMediaKind;
  chunkSizeBytes?: number;
  totalChunks?: number;
  clientMessageId?: string;
};

export type UploadMediaParams = {
  baseUrl: string;
  token: string;
  localUri: string;
  kind: RelayMediaKind;
  conversationId: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  clientMessageId?: string;
  chunkSizeBytes?: number;
  onProgress?: (progress: MediaTransferProgress) => void;
  signal?: AbortSignal;
};

export type UploadMediaResult = {
  fileId: string;
  uploadId?: string;
  sha256: string;
  sizeBytes: number;
  localUri: string;
  mimeType: string;
  fileName: string;
  originalName: string;
  status: string;
  usedFallback?: boolean;
};

export type DownloadMediaParams = {
  baseUrl: string;
  token: string;
  fileId: string;
  kind: RelayMediaKind;
  fileName?: string;
  mimeType?: string;
  expectedSha256?: string;
  expectedSize?: number;
  isPrivate?: boolean;
  isStatus?: boolean;
  onProgress?: (progress: MediaTransferProgress) => void;
  signal?: AbortSignal;
};

export type DownloadMediaResult = {
  fileId: string;
  localUri: string;
  sha256: string;
  sizeBytes: number;
  fileName: string;
  mimeType: string;
  fromCache: boolean;
  ackPending: boolean;
  usedFallback?: boolean;
};

export type MediaStatusResult = {
  fileId: string;
  status: string;
  progress?: number;
  sha256?: string;
  sizeBytes?: number;
  expiresAt?: string;
};

class TransferHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly isNetworkFailure: boolean;

  constructor(
    message: string,
    options: { status?: number; retryAfterMs?: number | null; isNetworkFailure?: boolean } = {}
  ) {
    super(message);
    this.name = 'TransferHttpError';
    this.status = options.status ?? 0;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.isNetworkFailure = options.isNetworkFailure ?? false;
  }
}

function createAbortError(message = 'Media transfer cancelled.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const numericSec = Number(trimmed);
  if (Number.isFinite(numericSec) && numericSec >= 0) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.round(numericSec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

function computeBackoffMs(attempt: number, retryAfterMs?: number | null): number {
  if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
    return Math.min(MAX_RETRY_DELAY_MS, retryAfterMs);
  }
  const exp = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** attempt);
  const jitter = 0.5 + Math.random() * 0.5;
  return Math.round(exp * jitter);
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

function isDirectFallbackEligible(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof TransferHttpError) {
    return (
      err.isNetworkFailure ||
      err.status === 0 ||
      err.status === 404 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  return true;
}

function buildClientAuthHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'x-relay-client': 'mobile',
    Authorization: `Bearer ${token}`,
    ...extra,
  };
  if (Platform.OS !== 'web') {
    headers['expo-origin'] = 'relay://';
  }
  return headers;
}

function buildTicketAuthHeaders(ticket: MediaTicket, extra?: Record<string, string>): Record<string, string> {
  return {
    ...(ticket.headers ?? {}),
    Authorization: `Bearer ${ticket.ticket}`,
    'X-Media-Ticket': ticket.ticket,
    ...extra,
  };
}

function extractErrorMessage(parsed: unknown, fallback: string): string {
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const msg = obj.error ?? obj.message ?? obj.detail;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim();
    }
  }
  if (typeof parsed === 'string' && parsed.trim()) {
    return parsed.trim().slice(0, 240);
  }
  return fallback;
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function asString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function asNumber(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() && Number.isFinite(Number(val))) {
      return Number(val);
    }
  }
  return undefined;
}

function normalizeTicketPayload(raw: unknown): MediaTicket {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const nested =
    root.ticket && typeof root.ticket === 'object'
      ? (root.ticket as Record<string, unknown>)
      : root.data && typeof root.data === 'object'
        ? (root.data as Record<string, unknown>)
        : root;

  const ticket = asString(nested, 'ticket', 'token') || asString(root, 'token') || '';
  const fileId = asString(nested, 'fileId', 'file_id') || asString(root, 'fileId', 'file_id') || '';
  if (!ticket && !fileId) {
    throw new Error('Server returned an invalid media ticket.');
  }

  const rawHeaders = nested.headers;
  const headers: Record<string, string> | undefined =
    rawHeaders && typeof rawHeaders === 'object'
      ? Object.fromEntries(
          Object.entries(rawHeaders as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : undefined;

  return {
    ticket,
    fileId,
    uploadId: asString(nested, 'uploadId', 'upload_id'),
    uploadUrl: asString(nested, 'uploadUrl', 'upload_url'),
    downloadUrl: asString(nested, 'downloadUrl', 'download_url'),
    fallbackUploadUrl: asString(nested, 'fallbackUploadUrl', 'fallback_upload_url'),
    fallbackDownloadUrl: asString(nested, 'fallbackDownloadUrl', 'fallback_download_url'),
    statusUrl: asString(nested, 'statusUrl', 'status_url'),
    expiresAt: asString(nested, 'expiresAt', 'expires_at'),
    chunkSizeBytes: asNumber(nested, 'chunkSizeBytes', 'chunk_size_bytes'),
    maxBytes: asNumber(nested, 'maxBytes', 'max_bytes'),
    sha256: asString(nested, 'ciphertextSha256', 'ciphertext_sha256', 'sha256'),
    sizeBytes: asNumber(nested, 'sizeBytes', 'size_bytes'),
    mimeType: asString(nested, 'mimeType', 'mime_type'),
    fileName: asString(nested, 'fileName', 'file_name'),
    headers,
  };
}

function resolveUrl(baseUrl: string, candidate: string | undefined, defaultPath: string): string {
  const normalizedBase = normalizeServerUrl(baseUrl);
  const raw = (candidate || '').trim();
  if (!raw) {
    return `${normalizedBase}${defaultPath.startsWith('/') ? defaultPath : `/${defaultPath}`}`;
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  return `${normalizedBase}${raw.startsWith('/') ? raw : `/${raw}`}`.replace(/\/+$/, '');
}

/**
 * Derives the FastAPI `/api/media` root from a ticket URL (whether it points to
 * `.../api/media/upload`, `.../api/media/uploads/init`, `.../api/media`, or an origin).
 */
function deriveMediaApiBase(baseUrl: string, uploadUrl?: string): string {
  const resolved = resolveUrl(baseUrl, uploadUrl, '/api/media');
  const trimmed = resolved.replace(/\/+$/, '');
  const idx = trimmed.indexOf('/api/media');
  if (idx >= 0) {
    return `${trimmed.slice(0, idx)}/api/media`;
  }
  return `${trimmed}/api/media`;
}

async function fetchJsonWithRetry<T>(
  url: string,
  init: RequestInit,
  options: { retries?: number; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxRetries = options.retries ?? DEFAULT_MAX_RETRIES;
  const timeoutMs = options.timeoutMs ?? 20_000;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    throwIfAborted(options.signal);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      const parsed = await parseResponseBody(response);
      if (!response.ok) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const err = new TransferHttpError(
          extractErrorMessage(parsed, `Media request failed (${response.status}).`),
          { status: response.status, retryAfterMs }
        );
        if (!isRetryableStatus(response.status) || attempt === maxRetries) {
          throw err;
        }
        lastError = err;
        await waitWithSignal(computeBackoffMs(attempt, retryAfterMs), options.signal);
        continue;
      }
      return parsed as T;
    } catch (err) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      const wrapped =
        err instanceof TransferHttpError
          ? err
          : new TransferHttpError(
              timedOut ? 'Media request timed out.' : 'Unable to reach media endpoint.',
              { status: 0, isNetworkFailure: true }
            );
      if (!isRetryableStatus(wrapped.status) || attempt === maxRetries) {
        throw wrapped;
      }
      lastError = wrapped;
      await waitWithSignal(computeBackoffMs(attempt, wrapped.retryAfterMs), options.signal);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Media request failed.');
}

function reportProgress(
  onProgress: ((progress: MediaTransferProgress) => void) | undefined,
  progress: Omit<MediaTransferProgress, 'fraction'>
): void {
  if (!onProgress) return;
  const fraction =
    progress.totalBytes > 0
      ? Math.max(0, Math.min(1, progress.bytesTransferred / progress.totalBytes))
      : progress.phase === 'done'
        ? 1
        : 0;
  onProgress({ ...progress, fraction });
}

export async function requestUploadTicket(
  baseUrl: string,
  token: string,
  params: UploadTicketParams,
  signal?: AbortSignal
): Promise<MediaTicket> {
  const url = `${normalizeServerUrl(baseUrl)}/api/client/media/upload-ticket`;
  const payload = await fetchJsonWithRetry<unknown>(
    url,
    {
      method: 'POST',
      headers: buildClientAuthHeaders(token, { 'Content-Type': 'application/json' }),
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
      body: JSON.stringify(params),
    },
    { retries: 2, timeoutMs: 15_000, signal }
  );
  return normalizeTicketPayload(payload);
}

export async function requestDownloadTicket(
  baseUrl: string,
  token: string,
  fileId: string,
  signal?: AbortSignal
): Promise<MediaTicket> {
  const url = `${normalizeServerUrl(baseUrl)}/api/client/media/${encodeURIComponent(fileId)}/download-ticket`;
  const payload = await fetchJsonWithRetry<unknown>(
    url,
    {
      method: 'POST',
      headers: buildClientAuthHeaders(token, { 'Content-Type': 'application/json' }),
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
      body: JSON.stringify({}),
    },
    { retries: 2, timeoutMs: 15_000, signal }
  );
  const ticket = normalizeTicketPayload(payload);
  return { ...ticket, fileId: ticket.fileId || fileId };
}

export async function ackMediaDownload(
  baseUrl: string,
  token: string,
  fileId: string,
  sha256: string,
  deviceId?: string,
  signal?: AbortSignal
): Promise<boolean> {
  const url = `${normalizeServerUrl(baseUrl)}/api/client/media/${encodeURIComponent(fileId)}/ack`;
  try {
    await fetchJsonWithRetry<unknown>(
      url,
      {
        method: 'POST',
        headers: buildClientAuthHeaders(token, { 'Content-Type': 'application/json' }),
        credentials: Platform.OS === 'web' ? 'include' : 'omit',
        body: JSON.stringify({ sha256, ...(deviceId ? { deviceId } : {}) }),
      },
      { retries: 1, timeoutMs: 10_000, signal }
    );
    return true;
  } catch {
    return false;
  }
}

export async function sendMediaHeartbeat(
  baseUrl: string,
  token: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; error?: string }> {
  const base = normalizeServerUrl(baseUrl);
  if (!base || !token) {
    return { ok: false, error: 'Server URL or auth token missing.' };
  }
  try {
    await fetchJsonWithRetry<unknown>(
      `${base}/api/client/media/heartbeat`,
      {
        method: 'POST',
        headers: buildClientAuthHeaders(token, { 'Content-Type': 'application/json' }),
        credentials: Platform.OS === 'web' ? 'include' : 'omit',
        body: JSON.stringify({}),
      },
      { retries: 1, timeoutMs: 10_000, signal }
    );
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to send media heartbeat.',
    };
  }
}

export async function getMediaStatus(
  baseUrl: string,
  ticket: MediaTicket,
  signal?: AbortSignal
): Promise<MediaStatusResult | null> {
  const mediaApiBase = deriveMediaApiBase(baseUrl, ticket.downloadUrl || ticket.uploadUrl);
  const url = resolveUrl(
    baseUrl,
    ticket.statusUrl,
    `${mediaApiBase.replace(normalizeServerUrl(baseUrl), '')}/${encodeURIComponent(ticket.fileId)}/status`
  );
  try {
    const raw = await fetchJsonWithRetry<unknown>(
      url.startsWith('http') ? url : `${mediaApiBase}/${encodeURIComponent(ticket.fileId)}/status`,
      {
        method: 'GET',
        headers: buildTicketAuthHeaders(ticket),
        credentials: 'omit',
      },
      { retries: 1, timeoutMs: 10_000, signal }
    );
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    return {
      fileId: asString(obj, 'fileId', 'file_id') || ticket.fileId,
      status: asString(obj, 'status') || 'unknown',
      progress: asNumber(obj, 'progress'),
      sha256: asString(obj, 'ciphertextSha256', 'ciphertext_sha256', 'sha256'),
      sizeBytes: asNumber(obj, 'sizeBytes', 'size_bytes'),
      expiresAt: asString(obj, 'expiresAt', 'expires_at'),
    };
  } catch {
    return null;
  }
}

async function readChunkBytes(
  localUri: string,
  offset: number,
  length: number,
  webBlob?: Blob
): Promise<Uint8Array<ArrayBuffer>> {
  if (Platform.OS === 'web') {
    const blob = webBlob ?? (await (await fetch(localUri)).blob());
    const slice = blob.slice(offset, offset + length);
    const buffer = await slice.arrayBuffer();
    return new Uint8Array(buffer);
  }

  const file = new File(localUri);
  const handle = file.open(FileMode.ReadOnly);
  try {
    handle.offset = offset;
    return await handle.readBytes(length);
  } finally {
    try {
      handle.close();
    } catch {
      // Ignore double-close errors.
    }
  }
}

async function uploadChunkWithRetry(
  url: string,
  ticket: MediaTicket,
  chunk: Uint8Array<ArrayBuffer>,
  chunkIndex: number,
  chunkSha256: string,
  signal?: AbortSignal
): Promise<void> {
  for (let attempt = 0; attempt <= DEFAULT_MAX_RETRIES; attempt += 1) {
    throwIfAborted(signal);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30_000);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: buildTicketAuthHeaders(ticket, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(chunk.byteLength),
          'X-Chunk-Index': String(chunkIndex),
          'X-Chunk-Sha256': chunkSha256,
          'X-Relay-Chunk-Sha256': chunkSha256,
        }),
        body: chunk,
        credentials: 'omit',
        signal: controller.signal,
      });

      if (!response.ok) {
        const parsed = await parseResponseBody(response);
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const err = new TransferHttpError(
          extractErrorMessage(parsed, `Chunk ${chunkIndex} upload failed (${response.status}).`),
          { status: response.status, retryAfterMs }
        );
        if (!isRetryableStatus(response.status) || attempt === DEFAULT_MAX_RETRIES) {
          throw err;
        }
        await waitWithSignal(computeBackoffMs(attempt, retryAfterMs), signal);
        continue;
      }
      return;
    } catch (err) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const wrapped =
        err instanceof TransferHttpError
          ? err
          : new TransferHttpError(
              timedOut ? `Chunk ${chunkIndex} timed out.` : `Chunk ${chunkIndex} network error.`,
              { status: 0, isNetworkFailure: true }
            );
      if (!isRetryableStatus(wrapped.status) || attempt === DEFAULT_MAX_RETRIES) {
        throw wrapped;
      }
      await waitWithSignal(computeBackoffMs(attempt, wrapped.retryAfterMs), signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function uploadViaNextFallback(
  params: UploadMediaParams,
  persisted: { uri: string; fileName: string; originalName: string; mimeType: string; sizeBytes: number; sha256: string },
  ticket: MediaTicket | null
): Promise<UploadMediaResult> {
  throwIfAborted(params.signal);
  const uploadUrl = resolveUrl(
    params.baseUrl,
    ticket?.fallbackUploadUrl,
    '/api/client/media/upload'
  );

  const form = new FormData();
  if (Platform.OS === 'web') {
    const res = await fetch(persisted.uri);
    const blob = await res.blob();
    form.append('file', blob, persisted.originalName);
  } else {
    form.append('file', {
      uri: persisted.uri,
      name: persisted.originalName,
      type: persisted.mimeType,
    } as unknown as Blob);
  }
  form.append('conversationId', params.conversationId);
  form.append('kind', params.kind);
  form.append('fileName', persisted.originalName);
  form.append('mimeType', persisted.mimeType);
  form.append('sizeBytes', String(persisted.sizeBytes));
  form.append('sha256', persisted.sha256);
  if (ticket?.fileId) form.append('fileId', ticket.fileId);
  if (params.clientMessageId) form.append('clientMessageId', params.clientMessageId);

  reportProgress(params.onProgress, {
    phase: 'fallback',
    bytesTransferred: 0,
    totalBytes: persisted.sizeBytes,
  });

  const result = await fetchJsonWithRetry<unknown>(
    uploadUrl,
    {
      method: 'POST',
      headers: buildClientAuthHeaders(params.token),
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
      body: form,
    },
    { retries: 1, timeoutMs: 60_000, signal: params.signal }
  );

  const obj = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const fileId = asString(obj, 'fileId', 'file_id', 'id') || ticket?.fileId;
  if (!fileId) {
    throw new Error('Fallback upload completed without returning a file ID.');
  }

  recordIndexedLocalMedia(fileId, {
    uri: persisted.uri,
    sha256: persisted.sha256,
    sizeBytes: persisted.sizeBytes,
    kind: params.kind,
    fileName: persisted.originalName,
    mimeType: persisted.mimeType,
    savedAt: new Date().toISOString(),
  });

  reportProgress(params.onProgress, {
    phase: 'done',
    bytesTransferred: persisted.sizeBytes,
    totalBytes: persisted.sizeBytes,
  });

  return {
    fileId,
    sha256: persisted.sha256,
    sizeBytes: persisted.sizeBytes,
    localUri: persisted.uri,
    mimeType: persisted.mimeType,
    fileName: persisted.fileName,
    originalName: persisted.originalName,
    status: asString(obj, 'status') || 'staged',
    usedFallback: true,
  };
}

export async function uploadMediaResumable(params: UploadMediaParams): Promise<UploadMediaResult> {
  throwIfAborted(params.signal);

  const inferredMime =
    params.mimeType || mimeFromExtension(params.fileName || params.localUri) || 'application/octet-stream';
  const inferredName = params.fileName || buildRelayFileName(params.kind, extensionFromMime(inferredMime));

  // 1. Persist outgoing copy atomically in Relay/Media/.../Sent/ and compute SHA-256 first.
  reportProgress(params.onProgress, {
    phase: 'persisting',
    bytesTransferred: 0,
    totalBytes: params.sizeBytes ?? 0,
  });

  const persisted = await persistLocalMedia(params.localUri, params.kind, {
    direction: 'outgoing',
    fileName: inferredName,
    mimeType: inferredMime,
    expectedSize: params.sizeBytes && params.sizeBytes > 0 ? params.sizeBytes : undefined,
  });

  throwIfAborted(params.signal);

  const chunkSizeBytes = Math.max(64 * 1024, params.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES);
  const totalChunks = Math.max(1, Math.ceil(persisted.sizeBytes / chunkSizeBytes));

  // 2. Request short-lived upload ticket from Next.js control plane.
  reportProgress(params.onProgress, {
    phase: 'ticket',
    bytesTransferred: 0,
    totalBytes: persisted.sizeBytes,
    totalChunks,
  });

  let ticket: MediaTicket;
  try {
    ticket = await requestUploadTicket(
      params.baseUrl,
      params.token,
      {
        conversationId: params.conversationId,
        fileName: persisted.originalName,
        mimeType: persisted.mimeType,
        sizeBytes: persisted.sizeBytes,
        sha256: persisted.sha256,
        kind: params.kind,
        chunkSizeBytes,
        totalChunks,
        clientMessageId: params.clientMessageId,
      },
      params.signal
    );
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw err;
  }

  const effectiveChunkSize = Math.max(
    64 * 1024,
    ticket.chunkSizeBytes && ticket.chunkSizeBytes > 0 ? ticket.chunkSizeBytes : chunkSizeBytes
  );
  const effectiveTotalChunks = Math.max(1, Math.ceil(persisted.sizeBytes / effectiveChunkSize));
  const mediaApiBase = deriveMediaApiBase(params.baseUrl, ticket.uploadUrl);
  let activeUploadId = ticket.uploadId;

  // 3. Direct chunked resumable upload against FastAPI ticket URL, with fallback to Next.js proxy.
  try {
    reportProgress(params.onProgress, {
      phase: 'initializing',
      bytesTransferred: 0,
      totalBytes: persisted.sizeBytes,
      totalChunks: effectiveTotalChunks,
    });

    const initRaw = await fetchJsonWithRetry<unknown>(
      `${mediaApiBase}/uploads/init`,
      {
        method: 'POST',
        headers: buildTicketAuthHeaders(ticket, { 'Content-Type': 'application/json' }),
        credentials: 'omit',
        body: JSON.stringify({
          fileId: ticket.fileId,
          uploadId: ticket.uploadId,
          conversationId: params.conversationId,
          fileName: persisted.originalName,
          mimeType: persisted.mimeType,
          sizeBytes: persisted.sizeBytes,
          totalSizeBytes: persisted.sizeBytes,
          chunkSizeBytes: effectiveChunkSize,
          totalChunks: effectiveTotalChunks,
          sha256: persisted.sha256,
          expectedSha256: persisted.sha256,
        }),
      },
      { retries: 1, timeoutMs: 15_000, signal: params.signal }
    );

    const initObj = initRaw && typeof initRaw === 'object' ? (initRaw as Record<string, unknown>) : {};
    activeUploadId = asString(initObj, 'uploadId', 'upload_id') || ticket.uploadId || ticket.fileId;
    const receivedRaw = initObj.receivedChunks ?? initObj.received_chunks;
    const receivedSet = new Set<number>(
      Array.isArray(receivedRaw)
        ? receivedRaw.filter((idx): idx is number => typeof idx === 'number' && Number.isInteger(idx))
        : []
    );

    const webBlob =
      Platform.OS === 'web' ? await (await fetch(persisted.uri)).blob() : undefined;

    let bytesSent = 0;
    for (let i = 0; i < effectiveTotalChunks; i += 1) {
      throwIfAborted(params.signal);
      const start = i * effectiveChunkSize;
      const length = Math.min(effectiveChunkSize, persisted.sizeBytes - start);

      if (receivedSet.has(i)) {
        bytesSent += length;
        reportProgress(params.onProgress, {
          phase: 'transferring',
          bytesTransferred: bytesSent,
          totalBytes: persisted.sizeBytes,
          chunkIndex: i,
          totalChunks: effectiveTotalChunks,
        });
        continue;
      }

      const chunk = await readChunkBytes(persisted.uri, start, length, webBlob);
      let chunkSha256 = '';
      try {
        chunkSha256 = await computeBytesSha256(chunk);
      } catch {
        // Non-HTTPS web fallback: server validates assembled file if chunk digest is empty.
      }

      const chunkUrl = `${mediaApiBase}/uploads/${encodeURIComponent(activeUploadId)}/chunks/${i}`;
      await uploadChunkWithRetry(chunkUrl, ticket, chunk, i, chunkSha256, params.signal);

      bytesSent += chunk.byteLength;
      reportProgress(params.onProgress, {
        phase: 'transferring',
        bytesTransferred: bytesSent,
        totalBytes: persisted.sizeBytes,
        chunkIndex: i,
        totalChunks: effectiveTotalChunks,
      });
    }

    reportProgress(params.onProgress, {
      phase: 'completing',
      bytesTransferred: persisted.sizeBytes,
      totalBytes: persisted.sizeBytes,
      totalChunks: effectiveTotalChunks,
    });

    const completeRaw = await fetchJsonWithRetry<unknown>(
      `${mediaApiBase}/uploads/${encodeURIComponent(activeUploadId)}/complete`,
      {
        method: 'POST',
        headers: buildTicketAuthHeaders(ticket, { 'Content-Type': 'application/json' }),
        credentials: 'omit',
        body: JSON.stringify({
          fileId: ticket.fileId,
          uploadId: activeUploadId,
          sha256: persisted.sha256,
          totalChunks: effectiveTotalChunks,
          sizeBytes: persisted.sizeBytes,
        }),
      },
      { retries: 2, timeoutMs: 30_000, signal: params.signal }
    );

    const completeObj =
      completeRaw && typeof completeRaw === 'object' ? (completeRaw as Record<string, unknown>) : {};
    const finalFileId = asString(completeObj, 'fileId', 'file_id') || ticket.fileId;
    const status = asString(completeObj, 'status') || 'staged';

    recordIndexedLocalMedia(finalFileId, {
      uri: persisted.uri,
      sha256: persisted.sha256,
      sizeBytes: persisted.sizeBytes,
      kind: params.kind,
      fileName: persisted.originalName,
      mimeType: persisted.mimeType,
      savedAt: new Date().toISOString(),
    });

    reportProgress(params.onProgress, {
      phase: 'done',
      bytesTransferred: persisted.sizeBytes,
      totalBytes: persisted.sizeBytes,
      totalChunks: effectiveTotalChunks,
    });

    return {
      fileId: finalFileId,
      uploadId: activeUploadId,
      sha256: persisted.sha256,
      sizeBytes: persisted.sizeBytes,
      localUri: persisted.uri,
      mimeType: persisted.mimeType,
      fileName: persisted.fileName,
      originalName: persisted.originalName,
      status,
    };
  } catch (err) {
    if (isAbortError(err)) {
      if (activeUploadId) {
        void fetch(`${mediaApiBase}/uploads/${encodeURIComponent(activeUploadId)}`, {
          method: 'DELETE',
          headers: buildTicketAuthHeaders(ticket),
          credentials: 'omit',
        }).catch(() => undefined);
      }
      throw err;
    }

    if (isDirectFallbackEligible(err)) {
      return uploadViaNextFallback(params, persisted, ticket);
    }

    throw err;
  }
}

async function downloadToPartNative(
  url: string,
  headers: Record<string, string>,
  partUri: string,
  expectedSize: number | undefined,
  onProgress: ((progress: MediaTransferProgress) => void) | undefined,
  signal?: AbortSignal
): Promise<{ headerSha256?: string }> {
  const partFile = new File(partUri);
  const existingSize = partFile.exists ? partFile.size || 0 : 0;

  // Attempt HTTP Range resume when a partial .part file exists and fits safely within resume memory cap.
  if (existingSize > 0 && (!expectedSize || expectedSize - existingSize <= MAX_IN_MEMORY_RANGE_RESUME_BYTES)) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { ...headers, Range: `bytes=${existingSize}-` },
        credentials: 'omit',
        signal,
      });

      if (response.status === 206) {
        const chunkBuffer = await response.arrayBuffer();
        const handle = partFile.open(FileMode.Append);
        try {
          await handle.writeBytes(new Uint8Array(chunkBuffer));
        } finally {
          try {
            handle.close();
          } catch {
            // Ignore close errors.
          }
        }
        const totalBytes = expectedSize ?? existingSize + chunkBuffer.byteLength;
        reportProgress(onProgress, {
          phase: 'transferring',
          bytesTransferred: existingSize + chunkBuffer.byteLength,
          totalBytes,
        });
        return {
          headerSha256: response.headers.get('x-relay-ciphertext-sha256') ?? undefined,
        };
      }

      if (response.status === 416) {
        // Range not satisfiable: file may already be complete; verify checksum downstream.
        return {
          headerSha256: response.headers.get('x-relay-ciphertext-sha256') ?? undefined,
        };
      }

      if (!response.ok) {
        const parsed = await parseResponseBody(response);
        throw new TransferHttpError(
          extractErrorMessage(parsed, `Download failed (${response.status}).`),
          { status: response.status, retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')) }
        );
      }
      // Server returned 200 instead of 206; fall through to clean full streaming download.
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (err instanceof TransferHttpError && !isRetryableStatus(err.status)) {
        throw err;
      }
      // Fall through to full streaming download.
    }
  }

  // Delete stale partial file before full streaming download so we never concatenate corrupt bytes.
  try {
    if (partFile.exists) {
      partFile.delete();
    }
  } catch {
    // Ignore cleanup errors.
  }

  const task = File.createDownloadTask(url, partFile, {
    headers,
    sessionType: 'foreground',
    signal,
    onProgress: ({ bytesWritten, totalBytes }) => {
      reportProgress(onProgress, {
        phase: 'transferring',
        bytesTransferred: bytesWritten,
        totalBytes: totalBytes > 0 ? totalBytes : expectedSize ?? 0,
      });
    },
  });

  try {
    const result = await task.downloadAsync();
    if (!result) {
      throw new TransferHttpError('Download paused before completion.', { status: 0, isNetworkFailure: true });
    }
    return {};
  } finally {
    try {
      task.release();
    } catch {
      // Ignore release errors.
    }
  }
}

async function downloadToWebPersisted(
  url: string,
  headers: Record<string, string>,
  params: DownloadMediaParams,
  resolvedSha256: string | undefined,
  resolvedSize: number | undefined
): Promise<{ uri: string; sha256: string; sizeBytes: number; fileName: string; mimeType: string }> {
  const response = await fetch(url, {
    method: 'GET',
    headers,
    credentials: Platform.OS === 'web' ? 'include' : 'omit',
    signal: params.signal,
  });
  if (!response.ok) {
    const parsed = await parseResponseBody(response);
    throw new TransferHttpError(
      extractErrorMessage(parsed, `Download failed (${response.status}).`),
      { status: response.status, retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')) }
    );
  }
  const headerSha = response.headers.get('x-relay-ciphertext-sha256') ?? undefined;
  const blob = await response.blob();
  const objectUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '';
  if (!objectUrl) {
    throw new Error('Browser object URL creation is unavailable.');
  }

  try {
    const persisted = await persistLocalMedia(objectUrl, params.kind, {
      direction: 'incoming',
      isPrivate: params.isPrivate,
      isStatus: params.isStatus,
      fileName: params.fileName,
      mimeType: params.mimeType || blob.type || undefined,
      expectedSize: resolvedSize,
      expectedSha256: resolvedSha256 || headerSha,
    });
    return {
      uri: persisted.uri,
      sha256: persisted.sha256,
      sizeBytes: persisted.sizeBytes,
      fileName: persisted.fileName,
      mimeType: persisted.mimeType,
    };
  } finally {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export async function downloadMediaResumable(
  params: DownloadMediaParams
): Promise<DownloadMediaResult> {
  throwIfAborted(params.signal);

  // 1. Check local Relay folder index first to avoid re-downloading already persisted files.
  const indexed = getIndexedLocalMedia(params.fileId);
  if (indexed && localFileExists(indexed.uri)) {
    const actualSize = getLocalFileSize(indexed.uri);
    const sizeOk = !params.expectedSize || actualSize === params.expectedSize;
    const hashOk =
      !params.expectedSha256 ||
      indexed.sha256.toLowerCase() === params.expectedSha256.trim().toLowerCase();
    if (actualSize > 0 && sizeOk && hashOk) {
      const ackOk = await ackMediaDownload(
        params.baseUrl,
        params.token,
        params.fileId,
        indexed.sha256,
        undefined,
        params.signal
      );
      reportProgress(params.onProgress, {
        phase: 'done',
        bytesTransferred: actualSize,
        totalBytes: actualSize,
      });
      return {
        fileId: params.fileId,
        localUri: indexed.uri,
        sha256: indexed.sha256,
        sizeBytes: actualSize,
        fileName: indexed.fileName,
        mimeType: indexed.mimeType,
        fromCache: true,
        ackPending: !ackOk,
      };
    }
  }

  // 2. Request short-lived download ticket from Next.js control plane.
  reportProgress(params.onProgress, {
    phase: 'ticket',
    bytesTransferred: 0,
    totalBytes: params.expectedSize ?? 0,
  });

  const ticket = await requestDownloadTicket(params.baseUrl, params.token, params.fileId, params.signal);
  const resolvedExpectedSha256 = params.expectedSha256 || ticket.sha256;
  const resolvedExpectedSize = params.expectedSize ?? ticket.sizeBytes;
  const resolvedMime =
    params.mimeType || ticket.mimeType || mimeFromExtension(params.fileName || ticket.fileName);
  const ext = extensionFromMime(resolvedMime);
  const targetDirUri = resolveTargetDir(params.kind, {
    direction: 'incoming',
    isPrivate: params.isPrivate,
    isStatus: params.isStatus,
  });
  const targetFileName =
    params.fileName && params.fileName.trim()
      ? params.fileName.trim().split(/[\\/]/).pop() || buildRelayFileName(params.kind, ext)
      : ticket.fileName || buildRelayFileName(params.kind, ext);

  const primaryUrl = resolveUrl(
    params.baseUrl,
    ticket.downloadUrl,
    `/api/media/${encodeURIComponent(params.fileId)}/download`
  );
  const fallbackUrl = resolveUrl(
    params.baseUrl,
    ticket.fallbackDownloadUrl,
    `/api/client/media/${encodeURIComponent(params.fileId)}/download`
  );

  // 3. Download to `.Shared/<fileId>.part`, verify SHA-256, and move atomically to Relay/Media/...
  let usedFallback = false;
  let savedUri = '';
  let savedSha256 = '';
  let savedSize = 0;
  let finalFileName = targetFileName;
  let finalMime = resolvedMime;

  const attempts: { url: string; headers: Record<string, string>; isFallback: boolean }[] = [
    { url: primaryUrl, headers: buildTicketAuthHeaders(ticket), isFallback: false },
    ...(fallbackUrl !== primaryUrl
      ? [{ url: fallbackUrl, headers: buildClientAuthHeaders(params.token), isFallback: true }]
      : []),
  ];

  let lastError: unknown;
  for (const candidate of attempts) {
    throwIfAborted(params.signal);
    try {
      if (Platform.OS === 'web') {
        const saved = await downloadToWebPersisted(
          candidate.url,
          candidate.headers,
          params,
          resolvedExpectedSha256,
          resolvedExpectedSize
        );
        savedUri = saved.uri;
        savedSha256 = saved.sha256;
        savedSize = saved.sizeBytes;
        finalFileName = saved.fileName;
        finalMime = saved.mimeType;
        usedFallback = candidate.isFallback;
        lastError = null;
        break;
      }

      const partUri = getPartFileUri(params.fileId);
      const { headerSha256 } = await downloadToPartNative(
        candidate.url,
        candidate.headers,
        partUri,
        resolvedExpectedSize,
        params.onProgress,
        params.signal
      );

      reportProgress(params.onProgress, {
        phase: 'verifying',
        bytesTransferred: resolvedExpectedSize ?? getLocalFileSize(partUri),
        totalBytes: resolvedExpectedSize ?? getLocalFileSize(partUri),
      });

      const finalUri = `${targetDirUri.replace(/\/+$/, '')}/${buildRelayFileName(params.kind, ext)}`;
      const committed = await savePartAtomically(
        partUri,
        finalUri,
        resolvedExpectedSize,
        resolvedExpectedSha256 || headerSha256
      );

      savedUri = committed.uri;
      savedSha256 = committed.sha256;
      savedSize = committed.sizeBytes;
      usedFallback = candidate.isFallback;
      lastError = null;
      break;
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastError = err;
      if (!candidate.isFallback && isDirectFallbackEligible(err)) {
        reportProgress(params.onProgress, {
          phase: 'fallback',
          bytesTransferred: 0,
          totalBytes: resolvedExpectedSize ?? 0,
        });
        continue;
      }
      throw err;
    }
  }

  if (lastError) {
    throw lastError instanceof Error ? lastError : new Error('Failed to download media.');
  }

  recordIndexedLocalMedia(params.fileId, {
    uri: savedUri,
    sha256: savedSha256,
    sizeBytes: savedSize,
    kind: params.kind,
    fileName: finalFileName,
    mimeType: finalMime,
    savedAt: new Date().toISOString(),
  });

  // 4. Send recipient ACK (never fail the completed download if offline — flag `ackPending: true`).
  reportProgress(params.onProgress, {
    phase: 'acknowledging',
    bytesTransferred: savedSize,
    totalBytes: savedSize,
  });

  const ackOk = await ackMediaDownload(
    params.baseUrl,
    params.token,
    params.fileId,
    savedSha256,
    undefined,
    params.signal
  );

  reportProgress(params.onProgress, {
    phase: 'done',
    bytesTransferred: savedSize,
    totalBytes: savedSize,
  });

  return {
    fileId: params.fileId,
    localUri: savedUri,
    sha256: savedSha256,
    sizeBytes: savedSize,
    fileName: finalFileName,
    mimeType: finalMime,
    fromCache: false,
    ackPending: !ackOk,
    usedFallback,
  };
}

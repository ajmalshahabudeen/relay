import { computeBytesSha256 } from './cipher';

import type {
  ExportGalleryResult,
  IndexedLocalMedia,
  PersistedRelayMedia,
  PersistLocalMediaOptions,
  RelayFolderMap,
  RelayMediaKind,
  RelayStorageUsage,
  ResolveTargetDirOptions,
  SavedAtomicPart,
  ShareFileResult,
  SweepRelayCacheOptions,
  SweepRelayCacheResult,
} from './relay-folders';

export type {
  ExportGalleryResult,
  IndexedLocalMedia,
  PersistedRelayMedia,
  PersistLocalMediaOptions,
  RelayFolderMap,
  RelayMediaKind,
  RelayStorageUsage,
  ResolveTargetDirOptions,
  SavedAtomicPart,
  ShareFileResult,
  SweepRelayCacheOptions,
  SweepRelayCacheResult,
};

type WebStoredEntry = {
  uri: string;
  accountKey: string;
  folderKey: keyof RelayStorageUsage['folders'];
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: number;
};

let activeAccountId: string | null = null;
let sequenceCounter = 0;

const webEntries = new Map<string, WebStoredEntry>();
const webMediaIndex = new Map<string, { accountKey: string; entry: IndexedLocalMedia }>();

function sanitizeAccountSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  return cleaned.slice(0, 64) || 'default';
}

function accountKeyFor(accountId?: string | null): string {
  const effective = accountId === undefined ? activeAccountId : accountId?.trim() || null;
  return effective ? sanitizeAccountSegment(effective) : 'default';
}

export function setActiveRelayAccount(accountId: string | null): void {
  const trimmed = accountId?.trim() ?? '';
  activeAccountId = trimmed ? sanitizeAccountSegment(trimmed) : null;
}

export function getActiveRelayAccount(): string | null {
  return activeAccountId;
}

export function getRelayRootDir(accountId?: string | null): string {
  const effective = accountId === undefined ? activeAccountId : accountId?.trim() || null;
  return effective ? `relay-web://Relay/Accounts/${sanitizeAccountSegment(effective)}` : 'relay-web://Relay';
}

function formatDateCompact(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export function getIsoWeekFolder(date: Date = new Date()): string {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${target.getUTCFullYear()}${String(weekNum).padStart(2, '0')}`;
}

export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop()?.split('?')[0]?.split('#')[0] ?? raw;
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_');
  return cleaned.slice(0, 96) || `file-${Date.now()}`;
}

export function extensionFromMime(mime: string | null | undefined): string {
  if (!mime) return '';
  const m = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  switch (m) {
    case 'image/jpeg':
    case 'image/jpg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'image/heic':
      return '.heic';
    case 'video/mp4':
      return '.mp4';
    case 'video/quicktime':
      return '.mov';
    case 'video/webm':
      return '.webm';
    case 'audio/mpeg':
      return '.mp3';
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
    case 'audio/aac':
      return '.m4a';
    case 'audio/ogg':
    case 'audio/opus':
      return '.ogg';
    case 'audio/wav':
    case 'audio/x-wav':
      return '.wav';
    case 'audio/webm':
      return '.webm';
    case 'application/pdf':
      return '.pdf';
    case 'application/zip':
      return '.zip';
    case 'application/json':
      return '.json';
    case 'text/plain':
      return '.txt';
    default:
      return '';
  }
}

export function mimeFromExtension(fileNameOrExt: string | null | undefined): string {
  if (!fileNameOrExt) return 'application/octet-stream';
  const cleaned = fileNameOrExt.split('?')[0]?.split('#')[0] ?? fileNameOrExt;
  const dot = cleaned.lastIndexOf('.');
  const ext = dot >= 0 ? cleaned.slice(dot + 1).toLowerCase() : cleaned.toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'webm':
      return 'video/webm';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'aac':
      return 'audio/mp4';
    case 'ogg':
    case 'opus':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    case 'pdf':
      return 'application/pdf';
    case 'zip':
      return 'application/zip';
    case 'json':
      return 'application/json';
    case 'txt':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

function defaultExtensionForKind(kind: RelayMediaKind): string {
  switch (kind) {
    case 'image':
    case 'profile':
    case 'status':
      return '.jpg';
    case 'video':
    case 'gif':
      return '.mp4';
    case 'audio':
    case 'voice':
      return '.m4a';
    case 'sticker':
      return '.webp';
    default:
      return '.bin';
  }
}

function prefixForKind(kind: RelayMediaKind): string {
  switch (kind) {
    case 'image':
      return 'IMG';
    case 'video':
      return 'VID';
    case 'audio':
      return 'AUD';
    case 'voice':
      return 'PTT';
    case 'sticker':
      return 'STK';
    case 'gif':
      return 'GIF';
    case 'profile':
      return 'PRO';
    case 'status':
      return 'STA';
    default:
      return 'DOC';
  }
}

function folderKeyForKind(kind: RelayMediaKind): keyof RelayStorageUsage['folders'] {
  switch (kind) {
    case 'image':
      return 'images';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    case 'voice':
      return 'voiceNotes';
    case 'sticker':
      return 'stickers';
    case 'gif':
      return 'gifs';
    case 'profile':
      return 'profilePhotos';
    case 'status':
      return 'statuses';
    default:
      return 'documents';
  }
}

export function buildRelayFileName(kind: RelayMediaKind, ext?: string, date: Date = new Date()): string {
  sequenceCounter = (sequenceCounter + 1) % 10000;
  const randomMix = (sequenceCounter * 7919 + (Date.now() % 10000) + Math.floor(Math.random() * 10000)) % 10000;
  const suffix = String(randomMix).padStart(4, '0');
  const cleaned = (ext ?? '').trim().toLowerCase().replace(/[^a-z0-9.]/g, '');
  const withDot = cleaned ? (cleaned.startsWith('.') ? cleaned : `.${cleaned}`) : defaultExtensionForKind(kind);
  return `${prefixForKind(kind)}-${formatDateCompact(date)}-RL${suffix}${withDot}`;
}

export function getRelayPaths(accountId?: string | null): RelayFolderMap {
  const root = getRelayRootDir(accountId);
  const media = `${root}/Media`;
  return {
    root,
    media,
    images: `${media}/Relay Images`,
    imagesSent: `${media}/Relay Images/Sent`,
    imagesPrivate: `${media}/Relay Images/Private`,
    video: `${media}/Relay Video`,
    videoSent: `${media}/Relay Video/Sent`,
    videoPrivate: `${media}/Relay Video/Private`,
    audio: `${media}/Relay Audio`,
    audioSent: `${media}/Relay Audio/Sent`,
    audioPrivate: `${media}/Relay Audio/Private`,
    voiceNotes: `${media}/Relay Voice Notes`,
    voiceNotesSent: `${media}/Relay Voice Notes/Sent`,
    documents: `${media}/Relay Documents`,
    documentsSent: `${media}/Relay Documents/Sent`,
    documentsPrivate: `${media}/Relay Documents/Private`,
    stickers: `${media}/Relay Stickers`,
    stickersPrivate: `${media}/Relay Stickers/Private`,
    gifs: `${media}/Relay Animated Gifs`,
    gifsSent: `${media}/Relay Animated Gifs/Sent`,
    gifsPrivate: `${media}/Relay Animated Gifs/Private`,
    profilePhotos: `${media}/Relay Profile Photos`,
    statuses: `${media}/.Statuses`,
    databases: `${root}/Databases`,
    backups: `${root}/Backups`,
    shared: `${root}/.Shared`,
  };
}

export function ensureRelayFolders(accountId?: string | null): RelayFolderMap {
  return getRelayPaths(accountId);
}

export function resolveTargetDir(kind: RelayMediaKind, opts: ResolveTargetDirOptions): string {
  const p = getRelayPaths(opts.accountId);
  const isOutgoing = opts.direction === 'outgoing';
  const isPrivate = opts.isPrivate === true;

  if (opts.isStatus || kind === 'status') return p.statuses;
  if (opts.isProfile || kind === 'profile') return p.profilePhotos;

  switch (kind) {
    case 'image':
      return isOutgoing ? p.imagesSent : isPrivate ? p.imagesPrivate : p.images;
    case 'video':
      return isOutgoing ? p.videoSent : isPrivate ? p.videoPrivate : p.video;
    case 'audio':
      return isOutgoing ? p.audioSent : isPrivate ? p.audioPrivate : p.audio;
    case 'voice':
      return isOutgoing ? p.voiceNotesSent : `${p.voiceNotes}/${getIsoWeekFolder(opts.date)}`;
    case 'sticker':
      return p.stickersPrivate;
    case 'gif':
      return isOutgoing ? p.gifsSent : isPrivate ? p.gifsPrivate : p.gifs;
    default:
      return isOutgoing ? p.documentsSent : isPrivate ? p.documentsPrivate : p.documents;
  }
}

export function getSharedTempDir(accountId?: string | null): string {
  return getRelayPaths(accountId).shared;
}

export function getPartFileUri(id: string, accountId?: string | null): string {
  return `${getSharedTempDir(accountId)}/${sanitizeFileName(id).replace(/\.part$/i, '')}.part`;
}

export function getChunkStagingDirUri(uploadId: string, accountId?: string | null): string {
  return `${getSharedTempDir(accountId)}/chunks/${sanitizeFileName(uploadId)}`;
}

export function localFileExists(uri: string | null | undefined): boolean {
  if (!uri) return false;
  return webEntries.has(uri) || uri.startsWith('blob:') || uri.startsWith('data:');
}

export function getLocalFileSize(uri: string | null | undefined): number {
  if (!uri) return 0;
  return webEntries.get(uri)?.sizeBytes ?? 0;
}

export async function savePartAtomically(
  partUri: string,
  finalUri: string,
  expectedSize?: number,
  expectedSha256?: string
): Promise<SavedAtomicPart> {
  const entry = webEntries.get(partUri);
  if (!entry) {
    return {
      uri: partUri || finalUri,
      sizeBytes: expectedSize ?? 0,
      sha256: expectedSha256?.trim().toLowerCase() ?? '',
    };
  }
  if (expectedSize !== undefined && expectedSize > 0 && entry.sizeBytes !== expectedSize) {
    throw new Error(`Media size mismatch (expected ${expectedSize} bytes, got ${entry.sizeBytes} bytes).`);
  }
  if (expectedSha256 && expectedSha256.trim().toLowerCase() !== entry.sha256) {
    throw new Error('Media integrity check failed (SHA-256 mismatch).');
  }
  return {
    uri: entry.uri,
    sizeBytes: entry.sizeBytes,
    sha256: entry.sha256,
  };
}

export async function persistLocalMedia(
  sourceUri: string,
  kind: RelayMediaKind,
  opts: PersistLocalMediaOptions = {}
): Promise<PersistedRelayMedia> {
  if (!sourceUri?.trim()) {
    throw new Error('Cannot persist media without a source URI.');
  }

  const response = await fetch(sourceUri);
  if (!response.ok) {
    throw new Error(`Failed to read media source on web (${response.status}).`);
  }
  const blob = await response.blob();
  const sizeBytes = blob.size;
  if (sizeBytes <= 0) {
    throw new Error('Media file is empty (0 bytes).');
  }
  if (opts.expectedSize && opts.expectedSize > 0 && sizeBytes !== opts.expectedSize) {
    throw new Error(`Media size mismatch (expected ${opts.expectedSize} bytes, got ${sizeBytes} bytes).`);
  }

  const buffer = await blob.arrayBuffer();
  let sha256 = '';
  try {
    sha256 = await computeBytesSha256(buffer);
  } catch {
    // Non-HTTPS web origins lack WebCrypto subtle.digest; preserve transfer when no expected hash was enforced.
    if (opts.expectedSha256) {
      throw new Error('SHA-256 verification requires HTTPS on web.');
    }
  }

  if (opts.expectedSha256 && sha256 !== opts.expectedSha256.trim().toLowerCase()) {
    throw new Error('Media integrity check failed (SHA-256 mismatch).');
  }

  const mimeType = opts.mimeType || blob.type || mimeFromExtension(opts.fileName) || 'application/octet-stream';
  const ext = extensionFromMime(mimeType) || defaultExtensionForKind(kind);
  const fileName = buildRelayFileName(kind, ext, opts.date);
  const originalName = sanitizeFileName(opts.fileName || fileName);
  const dirUri = resolveTargetDir(kind, {
    direction: opts.direction ?? 'outgoing',
    isPrivate: opts.isPrivate,
    isStatus: opts.isStatus,
    isProfile: opts.isProfile,
    date: opts.date,
    accountId: opts.accountId,
  });

  const ownedUri =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : sourceUri;

  webEntries.set(ownedUri, {
    uri: ownedUri,
    accountKey: accountKeyFor(opts.accountId),
    folderKey: folderKeyForKind(kind),
    fileName,
    mimeType,
    sizeBytes,
    sha256,
    createdAt: Date.now(),
  });

  return {
    uri: ownedUri,
    fileName,
    originalName,
    mimeType,
    sizeBytes,
    sha256,
    dirUri,
  };
}

function triggerBrowserDownload(uri: string, fileName: string): void {
  if (typeof document === 'undefined') return;
  const anchor = document.createElement('a');
  anchor.href = uri;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export async function exportToDeviceGallery(
  localUri: string,
  kind: RelayMediaKind
): Promise<ExportGalleryResult> {
  if (!localUri) {
    return { ok: false, reason: 'missing_file', error: 'Media URL is empty.' };
  }
  const entry = webEntries.get(localUri);
  const fileName = entry?.fileName || buildRelayFileName(kind);
  try {
    triggerBrowserDownload(localUri, fileName);
    return { ok: true, album: null };
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      error: err instanceof Error ? err.message : 'Unable to trigger download in browser.',
    };
  }
}

export async function shareLocalFile(
  localUri: string,
  mimeType?: string,
  dialogTitle?: string
): Promise<ShareFileResult> {
  if (!localUri) {
    return { ok: false, error: 'File URL is empty.' };
  }
  const entry = webEntries.get(localUri);
  const fileName = entry?.fileName || dialogTitle || 'relay-media';
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;

  try {
    if (nav && typeof nav.share === 'function') {
      try {
        const res = await fetch(localUri);
        const blob = await res.blob();
        const file = new File([blob], fileName, {
          type: mimeType || blob.type || 'application/octet-stream',
        });
        if (typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
          await nav.share({ files: [file], title: dialogTitle });
          return { ok: true };
        }
      } catch {
        // Fall through to URL share or browser download.
      }
      await nav.share({ title: dialogTitle, url: localUri });
      return { ok: true };
    }

    triggerBrowserDownload(localUri, fileName);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not share file in browser.',
    };
  }
}

export async function sweepRelayCache(
  options: SweepRelayCacheOptions = {}
): Promise<SweepRelayCacheResult> {
  const maxAgeMs = Math.max(0, options.maxAgeHours ?? 24) * 60 * 60 * 1000;
  const protectedSet = new Set((options.protectedUris ?? []).filter(Boolean));
  const targetAccount = accountKeyFor(options.accountId);
  const cutoff = Date.now() - maxAgeMs;
  let deletedFiles = 0;
  let freedBytes = 0;
  let remainingBytes = 0;

  for (const [uri, entry] of webEntries.entries()) {
    if (entry.accountKey !== targetAccount) continue;
    if (
      entry.folderKey === 'sharedCache' &&
      !protectedSet.has(uri) &&
      entry.createdAt < cutoff
    ) {
      if (uri.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(uri);
      }
      webEntries.delete(uri);
      deletedFiles += 1;
      freedBytes += entry.sizeBytes;
    } else if (entry.folderKey === 'sharedCache') {
      remainingBytes += entry.sizeBytes;
    }
  }

  return { deletedFiles, freedBytes, remainingBytes };
}

export async function getRelayStorageUsage(accountId?: string | null): Promise<RelayStorageUsage> {
  const targetAccount = accountKeyFor(accountId);
  const folders: RelayStorageUsage['folders'] = {
    images: 0,
    video: 0,
    audio: 0,
    voiceNotes: 0,
    documents: 0,
    stickers: 0,
    gifs: 0,
    profilePhotos: 0,
    statuses: 0,
    databases: 0,
    backups: 0,
    sharedCache: 0,
  };
  let totalBytes = 0;
  let filesCount = 0;

  for (const entry of webEntries.values()) {
    if (entry.accountKey !== targetAccount) continue;
    folders[entry.folderKey] += entry.sizeBytes;
    totalBytes += entry.sizeBytes;
    filesCount += 1;
  }

  return { totalBytes, filesCount, folders };
}

export async function clearAccountRelayFiles(
  accountId: string | null
): Promise<{ ok: boolean; freedBytes: number }> {
  const targetAccount = accountKeyFor(accountId);
  let freedBytes = 0;

  for (const [uri, entry] of webEntries.entries()) {
    if (entry.accountKey !== targetAccount) continue;
    if (uri.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(uri);
    }
    webEntries.delete(uri);
    freedBytes += entry.sizeBytes;
  }

  for (const [fileId, record] of webMediaIndex.entries()) {
    if (record.accountKey === targetAccount) {
      webMediaIndex.delete(fileId);
    }
  }

  if (activeAccountId === targetAccount) {
    activeAccountId = null;
  }

  return { ok: true, freedBytes };
}

export function getIndexedLocalMedia(
  fileId: string,
  accountId?: string | null
): IndexedLocalMedia | null {
  const record = webMediaIndex.get(fileId);
  if (!record || record.accountKey !== accountKeyFor(accountId)) return null;
  return record.entry;
}

export function recordIndexedLocalMedia(
  fileId: string,
  entry: IndexedLocalMedia,
  accountId?: string | null
): void {
  if (!fileId) return;
  webMediaIndex.set(fileId, { accountKey: accountKeyFor(accountId), entry });
}

export function removeIndexedLocalMedia(fileId: string, accountId?: string | null): void {
  const record = webMediaIndex.get(fileId);
  if (record && record.accountKey === accountKeyFor(accountId)) {
    webMediaIndex.delete(fileId);
  }
}

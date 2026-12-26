import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { withAppLockSuppressed } from './app-lock';
import { computeFileSha256 } from './cipher';

import type { MessageKind } from '@/types/relay';

export type RelayMediaKind = MessageKind | 'profile' | 'status';

export type RelayFolderMap = {
  root: string;
  media: string;
  images: string;
  imagesSent: string;
  imagesPrivate: string;
  video: string;
  videoSent: string;
  videoPrivate: string;
  audio: string;
  audioSent: string;
  audioPrivate: string;
  voiceNotes: string;
  voiceNotesSent: string;
  documents: string;
  documentsSent: string;
  documentsPrivate: string;
  stickers: string;
  stickersPrivate: string;
  gifs: string;
  gifsSent: string;
  gifsPrivate: string;
  profilePhotos: string;
  statuses: string;
  databases: string;
  backups: string;
  shared: string;
};

export type ResolveTargetDirOptions = {
  direction: 'incoming' | 'outgoing';
  isPrivate?: boolean;
  isStatus?: boolean;
  isProfile?: boolean;
  date?: Date;
  accountId?: string | null;
};

export type PersistLocalMediaOptions = {
  direction?: 'incoming' | 'outgoing';
  isPrivate?: boolean;
  isStatus?: boolean;
  isProfile?: boolean;
  fileName?: string;
  mimeType?: string;
  expectedSize?: number;
  expectedSha256?: string;
  date?: Date;
  accountId?: string | null;
  moveSource?: boolean;
};

export type PersistedRelayMedia = {
  uri: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  dirUri: string;
};

export type SavedAtomicPart = {
  uri: string;
  sizeBytes: number;
  sha256: string;
};

export type ExportGalleryResult =
  | { ok: true; album: string | null; assetId?: string }
  | {
      ok: false;
      reason: 'unavailable' | 'permission_denied' | 'unsupported_kind' | 'missing_file' | 'error';
      error: string;
    };

export type ShareFileResult = { ok: true } | { ok: false; error: string };

export type SweepRelayCacheOptions = {
  maxAgeHours?: number;
  maxCacheBytes?: number;
  protectedUris?: string[];
  accountId?: string | null;
};

export type SweepRelayCacheResult = {
  deletedFiles: number;
  freedBytes: number;
  remainingBytes: number;
};

export type RelayStorageUsage = {
  totalBytes: number;
  filesCount: number;
  folders: {
    images: number;
    video: number;
    audio: number;
    voiceNotes: number;
    documents: number;
    stickers: number;
    gifs: number;
    profilePhotos: number;
    statuses: number;
    databases: number;
    backups: number;
    sharedCache: number;
  };
};

export type IndexedLocalMedia = {
  uri: string;
  sha256: string;
  sizeBytes: number;
  kind: RelayMediaKind;
  fileName: string;
  mimeType: string;
  savedAt: string;
};

type MediaLibraryPermission = { granted: boolean; status?: string };
type MediaLibraryAsset = { id?: string; uri?: string };
type MediaLibraryAlbum = { id?: string; title?: string };
type MediaLibraryLike = {
  requestPermissionsAsync?: (writeOnly?: boolean) => Promise<MediaLibraryPermission>;
  saveToLibraryAsync?: (localUri: string) => Promise<void>;
  createAssetAsync?: (localUri: string) => Promise<MediaLibraryAsset>;
  getAlbumAsync?: (albumName: string) => Promise<MediaLibraryAlbum | null>;
  createAlbumAsync?: (
    albumName: string,
    asset?: MediaLibraryAsset,
    copyAsset?: boolean
  ) => Promise<MediaLibraryAlbum>;
  addAssetsToAlbumAsync?: (
    assets: MediaLibraryAsset | MediaLibraryAsset[],
    album: MediaLibraryAlbum | string,
    copyAsset?: boolean
  ) => Promise<boolean>;
};

const MEDIA_INDEX_FILE = 'media-index.json';
const NOMEDIA_FILE = '.nomedia';
const DEFAULT_MAX_AGE_HOURS = 24;
const DEFAULT_MAX_CACHE_BYTES = 512 * 1024 * 1024;
const MAX_MEDIA_INDEX_ENTRIES = 5000;

let activeAccountId: string | null = null;
let sequenceCounter = 0;

function sanitizeAccountSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  return cleaned.slice(0, 64) || 'default';
}

export function setActiveRelayAccount(accountId: string | null): void {
  const trimmed = accountId?.trim() ?? '';
  activeAccountId = trimmed ? sanitizeAccountSegment(trimmed) : null;
}

export function getActiveRelayAccount(): string | null {
  return activeAccountId;
}

function getRootDirectory(accountId?: string | null): Directory {
  const effective = accountId === undefined ? activeAccountId : accountId?.trim() || null;
  if (effective) {
    return new Directory(Paths.document, 'Relay', 'Accounts', sanitizeAccountSegment(effective));
  }
  return new Directory(Paths.document, 'Relay');
}

export function getRelayRootDir(accountId?: string | null): string {
  return getRootDirectory(accountId).uri;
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
    case 'image/heif':
      return '.heif';
    case 'video/mp4':
      return '.mp4';
    case 'video/quicktime':
      return '.mov';
    case 'video/webm':
      return '.webm';
    case 'video/3gpp':
      return '.3gp';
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
    case 'text/csv':
      return '.csv';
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
    case 'heic':
      return 'image/heic';
    case 'heif':
      return 'image/heif';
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
    case 'csv':
      return 'text/csv';
    default:
      return 'application/octet-stream';
  }
}

function extractExtension(source: string | undefined): string {
  if (!source) return '';
  const base = source.split(/[\\/]/).pop()?.split('?')[0]?.split('#')[0] ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  const ext = base.slice(dot).toLowerCase();
  if (!/^\.[a-z0-9]{1,8}$/.test(ext)) return '';
  return ext;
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

function normalizeExtension(ext: string | undefined, kind: RelayMediaKind): string {
  const cleaned = (ext ?? '').trim().toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (!cleaned) return defaultExtensionForKind(kind);
  const withDot = cleaned.startsWith('.') ? cleaned : `.${cleaned}`;
  return withDot.length <= 9 ? withDot : defaultExtensionForKind(kind);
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

export function buildRelayFileName(kind: RelayMediaKind, ext?: string, date: Date = new Date()): string {
  sequenceCounter = (sequenceCounter + 1) % 10000;
  const randomMix = (sequenceCounter * 7919 + (Date.now() % 10000) + Math.floor(Math.random() * 10000)) % 10000;
  const suffix = String(randomMix).padStart(4, '0');
  const normalizedExt = normalizeExtension(ext, kind);
  return `${prefixForKind(kind)}-${formatDateCompact(date)}-RL${suffix}${normalizedExt}`;
}

function ensureDir(dir: Directory): Directory {
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function ensureNoMedia(dir: Directory): void {
  ensureDir(dir);
  const marker = new File(dir, NOMEDIA_FILE);
  if (!marker.exists) {
    try {
      marker.create({ intermediates: true, overwrite: false });
    } catch {
      // Non-fatal if OS/sandbox denies marker creation.
    }
  }
}

function buildDirectoryObjects(accountId?: string | null) {
  const root = getRootDirectory(accountId);
  const media = new Directory(root, 'Media');

  const images = new Directory(media, 'Relay Images');
  const imagesSent = new Directory(images, 'Sent');
  const imagesPrivate = new Directory(images, 'Private');

  const video = new Directory(media, 'Relay Video');
  const videoSent = new Directory(video, 'Sent');
  const videoPrivate = new Directory(video, 'Private');

  const audio = new Directory(media, 'Relay Audio');
  const audioSent = new Directory(audio, 'Sent');
  const audioPrivate = new Directory(audio, 'Private');

  const voiceNotes = new Directory(media, 'Relay Voice Notes');
  const voiceNotesSent = new Directory(voiceNotes, 'Sent');

  const documents = new Directory(media, 'Relay Documents');
  const documentsSent = new Directory(documents, 'Sent');
  const documentsPrivate = new Directory(documents, 'Private');

  const stickers = new Directory(media, 'Relay Stickers');
  const stickersPrivate = new Directory(stickers, 'Private');

  const gifs = new Directory(media, 'Relay Animated Gifs');
  const gifsSent = new Directory(gifs, 'Sent');
  const gifsPrivate = new Directory(gifs, 'Private');

  const profilePhotos = new Directory(media, 'Relay Profile Photos');
  const statuses = new Directory(media, '.Statuses');

  const databases = new Directory(root, 'Databases');
  const backups = new Directory(root, 'Backups');
  const shared = new Directory(root, '.Shared');

  return {
    root,
    media,
    images,
    imagesSent,
    imagesPrivate,
    video,
    videoSent,
    videoPrivate,
    audio,
    audioSent,
    audioPrivate,
    voiceNotes,
    voiceNotesSent,
    documents,
    documentsSent,
    documentsPrivate,
    stickers,
    stickersPrivate,
    gifs,
    gifsSent,
    gifsPrivate,
    profilePhotos,
    statuses,
    databases,
    backups,
    shared,
  };
}

export function getRelayPaths(accountId?: string | null): RelayFolderMap {
  const d = buildDirectoryObjects(accountId);
  return {
    root: d.root.uri,
    media: d.media.uri,
    images: d.images.uri,
    imagesSent: d.imagesSent.uri,
    imagesPrivate: d.imagesPrivate.uri,
    video: d.video.uri,
    videoSent: d.videoSent.uri,
    videoPrivate: d.videoPrivate.uri,
    audio: d.audio.uri,
    audioSent: d.audioSent.uri,
    audioPrivate: d.audioPrivate.uri,
    voiceNotes: d.voiceNotes.uri,
    voiceNotesSent: d.voiceNotesSent.uri,
    documents: d.documents.uri,
    documentsSent: d.documentsSent.uri,
    documentsPrivate: d.documentsPrivate.uri,
    stickers: d.stickers.uri,
    stickersPrivate: d.stickersPrivate.uri,
    gifs: d.gifs.uri,
    gifsSent: d.gifsSent.uri,
    gifsPrivate: d.gifsPrivate.uri,
    profilePhotos: d.profilePhotos.uri,
    statuses: d.statuses.uri,
    databases: d.databases.uri,
    backups: d.backups.uri,
    shared: d.shared.uri,
  };
}

export function ensureRelayFolders(accountId?: string | null): RelayFolderMap {
  const d = buildDirectoryObjects(accountId);

  // Public-style media parents
  ensureDir(d.images);
  ensureDir(d.video);
  ensureDir(d.audio);
  ensureDir(d.documents);
  ensureDir(d.gifs);

  // Private / hidden directories with .nomedia markers
  const hiddenDirs = [
    d.imagesSent,
    d.imagesPrivate,
    d.videoSent,
    d.videoPrivate,
    d.audioSent,
    d.audioPrivate,
    d.voiceNotes,
    d.voiceNotesSent,
    d.documentsSent,
    d.documentsPrivate,
    d.stickers,
    d.stickersPrivate,
    d.gifsSent,
    d.gifsPrivate,
    d.profilePhotos,
    d.statuses,
    d.databases,
    d.backups,
    d.shared,
  ];
  for (const dir of hiddenDirs) {
    ensureNoMedia(dir);
  }

  return getRelayPaths(accountId);
}

function resolveTargetDirObject(kind: RelayMediaKind, opts: ResolveTargetDirOptions): Directory {
  const d = buildDirectoryObjects(opts.accountId);
  const isOutgoing = opts.direction === 'outgoing';
  const isPrivate = opts.isPrivate === true;

  if (opts.isStatus || kind === 'status') {
    ensureNoMedia(d.statuses);
    return d.statuses;
  }
  if (opts.isProfile || kind === 'profile') {
    ensureNoMedia(d.profilePhotos);
    return d.profilePhotos;
  }

  switch (kind) {
    case 'image': {
      const target = isOutgoing ? d.imagesSent : isPrivate ? d.imagesPrivate : d.images;
      if (isOutgoing || isPrivate) ensureNoMedia(target);
      else ensureDir(target);
      return target;
    }
    case 'video': {
      const target = isOutgoing ? d.videoSent : isPrivate ? d.videoPrivate : d.video;
      if (isOutgoing || isPrivate) ensureNoMedia(target);
      else ensureDir(target);
      return target;
    }
    case 'audio': {
      const target = isOutgoing ? d.audioSent : isPrivate ? d.audioPrivate : d.audio;
      if (isOutgoing || isPrivate) ensureNoMedia(target);
      else ensureDir(target);
      return target;
    }
    case 'voice': {
      ensureNoMedia(d.voiceNotes);
      if (isOutgoing) {
        ensureNoMedia(d.voiceNotesSent);
        return d.voiceNotesSent;
      }
      const weekDir = new Directory(d.voiceNotes, getIsoWeekFolder(opts.date));
      ensureNoMedia(weekDir);
      return weekDir;
    }
    case 'sticker': {
      ensureNoMedia(d.stickers);
      ensureNoMedia(d.stickersPrivate);
      return d.stickersPrivate;
    }
    case 'gif': {
      const target = isOutgoing ? d.gifsSent : isPrivate ? d.gifsPrivate : d.gifs;
      if (isOutgoing || isPrivate) ensureNoMedia(target);
      else ensureDir(target);
      return target;
    }
    default: {
      const target = isOutgoing ? d.documentsSent : isPrivate ? d.documentsPrivate : d.documents;
      if (isOutgoing || isPrivate) ensureNoMedia(target);
      else ensureDir(target);
      return target;
    }
  }
}

export function resolveTargetDir(kind: RelayMediaKind, opts: ResolveTargetDirOptions): string {
  return resolveTargetDirObject(kind, opts).uri;
}

export function getSharedTempDir(accountId?: string | null): string {
  const dir = buildDirectoryObjects(accountId).shared;
  ensureNoMedia(dir);
  return dir.uri;
}

export function getPartFileUri(id: string, accountId?: string | null): string {
  const dir = buildDirectoryObjects(accountId).shared;
  ensureNoMedia(dir);
  const safe = sanitizeFileName(id).replace(/\.part$/i, '');
  return new File(dir, `${safe}.part`).uri;
}

export function getChunkStagingDirUri(uploadId: string, accountId?: string | null): string {
  const dir = new Directory(buildDirectoryObjects(accountId).shared, 'chunks', sanitizeFileName(uploadId));
  ensureNoMedia(dir);
  return dir.uri;
}

export function localFileExists(uri: string | null | undefined): boolean {
  if (!uri) return false;
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

export function getLocalFileSize(uri: string | null | undefined): number {
  if (!uri) return 0;
  try {
    const file = new File(uri);
    return file.exists ? file.size || 0 : 0;
  } catch {
    return 0;
  }
}

function allocateUniqueFile(dir: Directory, kind: RelayMediaKind, ext: string, date?: Date): File {
  ensureDir(dir);
  for (let i = 0; i < 12; i += 1) {
    const candidate = new File(dir, buildRelayFileName(kind, ext, date));
    if (!candidate.exists) {
      return candidate;
    }
  }
  const fallbackName = `${prefixForKind(kind)}-${formatDateCompact(date ?? new Date())}-RL${Date.now().toString(36).slice(-6).toUpperCase()}${normalizeExtension(ext, kind)}`;
  return new File(dir, fallbackName);
}

function safeDeleteFile(file: File): void {
  try {
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Ignore cleanup errors.
  }
}

export async function savePartAtomically(
  partUri: string,
  finalUri: string,
  expectedSize?: number,
  expectedSha256?: string
): Promise<SavedAtomicPart> {
  if (!partUri || !finalUri) {
    throw new Error('Both partUri and finalUri are required for atomic save.');
  }

  const partFile = new File(partUri);
  if (!partFile.exists) {
    throw new Error('Temporary download file is missing.');
  }

  const sizeBytes = partFile.size || 0;
  if (sizeBytes <= 0) {
    safeDeleteFile(partFile);
    throw new Error('Media file is empty (0 bytes).');
  }

  if (expectedSize !== undefined && expectedSize > 0 && sizeBytes !== expectedSize) {
    safeDeleteFile(partFile);
    throw new Error(`Media size mismatch (expected ${expectedSize} bytes, got ${sizeBytes} bytes).`);
  }

  let sha256: string;
  try {
    sha256 = await computeFileSha256(partFile.uri);
  } catch (err) {
    safeDeleteFile(partFile);
    throw err;
  }

  if (expectedSha256 && expectedSha256.trim()) {
    const expected = expectedSha256.trim().toLowerCase();
    if (sha256 !== expected) {
      safeDeleteFile(partFile);
      throw new Error('Media integrity check failed (SHA-256 mismatch).');
    }
  }

  const finalFile = new File(finalUri);
  ensureDir(finalFile.parentDirectory);
  await partFile.move(finalFile, { overwrite: true });

  return {
    uri: finalFile.uri,
    sizeBytes,
    sha256,
  };
}

export async function persistLocalMedia(
  sourceUri: string,
  kind: RelayMediaKind,
  opts: PersistLocalMediaOptions = {}
): Promise<PersistedRelayMedia> {
  const trimmedSource = sourceUri?.trim() ?? '';
  if (!trimmedSource) {
    throw new Error('Cannot persist media without a source URI.');
  }

  const date = opts.date ?? new Date();
  const targetDir = resolveTargetDirObject(kind, {
    direction: opts.direction ?? 'outgoing',
    isPrivate: opts.isPrivate,
    isStatus: opts.isStatus,
    isProfile: opts.isProfile,
    date,
    accountId: opts.accountId,
  });

  const inferredExt =
    extractExtension(opts.fileName) ||
    extensionFromMime(opts.mimeType) ||
    extractExtension(trimmedSource) ||
    defaultExtensionForKind(kind);
  const resolvedExt = normalizeExtension(inferredExt, kind);
  const resolvedMime =
    opts.mimeType?.trim() || mimeFromExtension(resolvedExt) || 'application/octet-stream';
  const originalName = sanitizeFileName(
    opts.fileName || trimmedSource || buildRelayFileName(kind, resolvedExt, date)
  );

  // If the file is already persisted inside the target Relay directory, verify and reuse it in place.
  const normalizedDir = targetDir.uri.endsWith('/') ? targetDir.uri : `${targetDir.uri}/`;
  if (trimmedSource.startsWith(normalizedDir)) {
    const existing = new File(trimmedSource);
    if (!existing.exists) {
      throw new Error('Persisted media file is missing from Relay storage.');
    }
    const sizeBytes = existing.size || 0;
    if (sizeBytes <= 0) {
      throw new Error('Persisted media file is empty (0 bytes).');
    }
    if (opts.expectedSize && opts.expectedSize > 0 && sizeBytes !== opts.expectedSize) {
      throw new Error(
        `Media size mismatch (expected ${opts.expectedSize} bytes, got ${sizeBytes} bytes).`
      );
    }
    const sha256 = await computeFileSha256(existing.uri);
    if (opts.expectedSha256 && opts.expectedSha256.trim().toLowerCase() !== sha256) {
      throw new Error('Media integrity check failed (SHA-256 mismatch).');
    }
    return {
      uri: existing.uri,
      fileName: existing.name || originalName,
      originalName,
      mimeType: resolvedMime,
      sizeBytes,
      sha256,
      dirUri: targetDir.uri,
    };
  }

  ensureRelayFolders(opts.accountId);
  const sharedDir = buildDirectoryObjects(opts.accountId).shared;
  ensureNoMedia(sharedDir);

  const partId = `stage-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const partFile = new File(sharedDir, `${partId}.part`);
  const sourceFile = new File(trimmedSource);

  try {
    if (opts.moveSource) {
      await sourceFile.move(partFile, { overwrite: true });
    } else {
      await sourceFile.copy(partFile, { overwrite: true });
    }
  } catch (err) {
    safeDeleteFile(partFile);
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to copy media into persistent Relay storage: ${detail}`);
  }

  const finalFile = allocateUniqueFile(targetDir, kind, resolvedExt, date);
  const committed = await savePartAtomically(
    partFile.uri,
    finalFile.uri,
    opts.expectedSize,
    opts.expectedSha256
  );

  return {
    uri: committed.uri,
    fileName: finalFile.name,
    originalName,
    mimeType: resolvedMime,
    sizeBytes: committed.sizeBytes,
    sha256: committed.sha256,
    dirUri: targetDir.uri,
  };
}

function loadMediaLibrary(): MediaLibraryLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-media-library') as MediaLibraryLike | undefined;
    return mod ?? null;
  } catch {
    return null;
  }
}

export async function exportToDeviceGallery(
  localUri: string,
  kind: RelayMediaKind
): Promise<ExportGalleryResult> {
  if (!localUri || !localFileExists(localUri)) {
    return {
      ok: false,
      reason: 'missing_file',
      error: 'Local media file is not available to export.',
    };
  }

  let albumName: string | null = null;
  if (kind === 'image' || kind === 'gif' || kind === 'sticker' || kind === 'status') {
    albumName = 'Relay Images';
  } else if (kind === 'video') {
    albumName = 'Relay Video';
  } else {
    return {
      ok: false,
      reason: 'unsupported_kind',
      error: 'Only photos, GIFs, and videos can be saved to the device gallery.',
    };
  }

  const mediaLib = loadMediaLibrary();
  if (!mediaLib || typeof mediaLib.requestPermissionsAsync !== 'function') {
    return {
      ok: false,
      reason: 'unavailable',
      error: 'Gallery export requires a build with expo-media-library installed.',
    };
  }

  try {
    const permission = await withAppLockSuppressed(() => mediaLib.requestPermissionsAsync!(true));
    if (!permission?.granted) {
      return {
        ok: false,
        reason: 'permission_denied',
        error: 'Allow media save permission to export to your gallery.',
      };
    }

    if (
      typeof mediaLib.createAssetAsync === 'function' &&
      typeof mediaLib.createAlbumAsync === 'function'
    ) {
      try {
        const asset = await mediaLib.createAssetAsync(localUri);
        const existingAlbum =
          typeof mediaLib.getAlbumAsync === 'function'
            ? await mediaLib.getAlbumAsync(albumName)
            : null;
        if (existingAlbum && typeof mediaLib.addAssetsToAlbumAsync === 'function') {
          await mediaLib.addAssetsToAlbumAsync([asset], existingAlbum, false);
        } else {
          await mediaLib.createAlbumAsync(albumName, asset, false);
        }
        return { ok: true, album: albumName, assetId: asset.id };
      } catch {
        // Scoped-storage write-only permissions or Expo Go can block album lookup; fall back to plain save.
      }
    }

    if (typeof mediaLib.saveToLibraryAsync === 'function') {
      await mediaLib.saveToLibraryAsync(localUri);
      return { ok: true, album: null };
    }

    return {
      ok: false,
      reason: 'unavailable',
      error: 'Gallery saving is not supported on this device.',
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      error: err instanceof Error ? err.message : 'Unable to save media to device gallery.',
    };
  }
}

export async function shareLocalFile(
  localUri: string,
  mimeType?: string,
  dialogTitle?: string
): Promise<ShareFileResult> {
  if (!localUri || !localFileExists(localUri)) {
    return { ok: false, error: 'File is not available locally to share.' };
  }

  try {
    const available = await Sharing.isAvailableAsync();
    if (!available) {
      return { ok: false, error: 'System file sharing is unavailable on this device.' };
    }

    await withAppLockSuppressed(() =>
      Sharing.shareAsync(localUri, {
        mimeType: mimeType || mimeFromExtension(localUri),
        dialogTitle,
      })
    );
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not open system share sheet.',
    };
  }
}

type WalkEntry = {
  file: File;
  size: number;
  lastModified: number;
};

function collectFilesRecursively(dir: Directory, out: WalkEntry[]): void {
  if (!dir.exists) return;
  let items: (Directory | File)[];
  try {
    items = dir.list();
  } catch {
    return;
  }
  for (const item of items) {
    if (item instanceof Directory) {
      collectFilesRecursively(item, out);
    } else {
      const name = item.name;
      if (name === NOMEDIA_FILE) continue;
      out.push({
        file: item,
        size: item.size || 0,
        lastModified: item.lastModified ?? item.modificationTime ?? 0,
      });
    }
  }
}

function sumDirectoryBytes(dir: Directory): { bytes: number; count: number } {
  const entries: WalkEntry[] = [];
  collectFilesRecursively(dir, entries);
  let bytes = 0;
  for (const entry of entries) {
    bytes += entry.size;
  }
  return { bytes, count: entries.length };
}

function removeEmptySubdirectories(dir: Directory): void {
  if (!dir.exists) return;
  let items: (Directory | File)[];
  try {
    items = dir.list();
  } catch {
    return;
  }
  for (const item of items) {
    if (item instanceof Directory) {
      removeEmptySubdirectories(item);
      try {
        const remaining = item.list().filter((child) => !(child instanceof File && child.name === NOMEDIA_FILE));
        if (remaining.length === 0) {
          item.delete();
        }
      } catch {
        // Ignore directory removal failure.
      }
    }
  }
}

export async function sweepRelayCache(
  options: SweepRelayCacheOptions = {}
): Promise<SweepRelayCacheResult> {
  const maxAgeHours = options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS;
  const maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
  const protectedSet = new Set((options.protectedUris ?? []).filter(Boolean));
  const sharedDir = buildDirectoryObjects(options.accountId).shared;

  if (!sharedDir.exists) {
    return { deletedFiles: 0, freedBytes: 0, remainingBytes: 0 };
  }

  const indexUri = new File(sharedDir, MEDIA_INDEX_FILE).uri;
  protectedSet.add(indexUri);

  const entries: WalkEntry[] = [];
  collectFilesRecursively(sharedDir, entries);

  const cutoffMs = Date.now() - Math.max(0, maxAgeHours) * 60 * 60 * 1000;
  let deletedFiles = 0;
  let freedBytes = 0;
  const survivors: WalkEntry[] = [];

  for (const entry of entries) {
    if (protectedSet.has(entry.file.uri)) {
      survivors.push(entry);
      continue;
    }
    const isStale = entry.lastModified > 0 && entry.lastModified < cutoffMs;
    if (isStale) {
      safeDeleteFile(entry.file);
      deletedFiles += 1;
      freedBytes += entry.size;
    } else {
      survivors.push(entry);
    }
  }

  // Enforce max cache budget across remaining non-protected cache entries (oldest first).
  let remainingBytes = survivors.reduce((acc, item) => acc + item.size, 0);
  if (remainingBytes > maxCacheBytes) {
    const evictable = survivors
      .filter((item) => !protectedSet.has(item.file.uri))
      .sort((a, b) => a.lastModified - b.lastModified);
    for (const entry of evictable) {
      if (remainingBytes <= maxCacheBytes) break;
      safeDeleteFile(entry.file);
      deletedFiles += 1;
      freedBytes += entry.size;
      remainingBytes -= entry.size;
    }
  }

  removeEmptySubdirectories(sharedDir);

  return {
    deletedFiles,
    freedBytes,
    remainingBytes: Math.max(0, remainingBytes),
  };
}

export async function getRelayStorageUsage(accountId?: string | null): Promise<RelayStorageUsage> {
  const d = buildDirectoryObjects(accountId);
  const images = sumDirectoryBytes(d.images);
  const video = sumDirectoryBytes(d.video);
  const audio = sumDirectoryBytes(d.audio);
  const voiceNotes = sumDirectoryBytes(d.voiceNotes);
  const documents = sumDirectoryBytes(d.documents);
  const stickers = sumDirectoryBytes(d.stickers);
  const gifs = sumDirectoryBytes(d.gifs);
  const profilePhotos = sumDirectoryBytes(d.profilePhotos);
  const statuses = sumDirectoryBytes(d.statuses);
  const databases = sumDirectoryBytes(d.databases);
  const backups = sumDirectoryBytes(d.backups);
  const sharedCache = sumDirectoryBytes(d.shared);

  const totalBytes =
    images.bytes +
    video.bytes +
    audio.bytes +
    voiceNotes.bytes +
    documents.bytes +
    stickers.bytes +
    gifs.bytes +
    profilePhotos.bytes +
    statuses.bytes +
    databases.bytes +
    backups.bytes +
    sharedCache.bytes;

  const filesCount =
    images.count +
    video.count +
    audio.count +
    voiceNotes.count +
    documents.count +
    stickers.count +
    gifs.count +
    profilePhotos.count +
    statuses.count +
    databases.count +
    backups.count +
    sharedCache.count;

  return {
    totalBytes,
    filesCount,
    folders: {
      images: images.bytes,
      video: video.bytes,
      audio: audio.bytes,
      voiceNotes: voiceNotes.bytes,
      documents: documents.bytes,
      stickers: stickers.bytes,
      gifs: gifs.bytes,
      profilePhotos: profilePhotos.bytes,
      statuses: statuses.bytes,
      databases: databases.bytes,
      backups: backups.bytes,
      sharedCache: sharedCache.bytes,
    },
  };
}

export async function clearAccountRelayFiles(
  accountId: string | null
): Promise<{ ok: boolean; freedBytes: number }> {
  try {
    let freedBytes = 0;
    const trimmed = accountId?.trim() ?? '';
    if (trimmed) {
      const accountDir = new Directory(
        Paths.document,
        'Relay',
        'Accounts',
        sanitizeAccountSegment(trimmed)
      );
      if (accountDir.exists) {
        freedBytes = sumDirectoryBytes(accountDir).bytes;
        accountDir.delete();
      }
      if (activeAccountId === sanitizeAccountSegment(trimmed)) {
        activeAccountId = null;
      }
      return { ok: true, freedBytes };
    }

    // Legacy non-namespaced Relay root cleanup (never touches exported gallery albums).
    const d = buildDirectoryObjects(null);
    for (const dir of [d.media, d.databases, d.backups, d.shared]) {
      if (dir.exists) {
        freedBytes += sumDirectoryBytes(dir).bytes;
        dir.delete();
      }
    }
    return { ok: true, freedBytes };
  } catch {
    return { ok: false, freedBytes: 0 };
  }
}

function getIndexFile(accountId?: string | null): File {
  const sharedDir = buildDirectoryObjects(accountId).shared;
  ensureNoMedia(sharedDir);
  return new File(sharedDir, MEDIA_INDEX_FILE);
}

function readMediaIndex(accountId?: string | null): Record<string, IndexedLocalMedia> {
  try {
    const file = getIndexFile(accountId);
    if (!file.exists) return {};
    const parsed = JSON.parse(file.textSync()) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, IndexedLocalMedia>) : {};
  } catch {
    return {};
  }
}

function writeMediaIndex(index: Record<string, IndexedLocalMedia>, accountId?: string | null): void {
  const keys = Object.keys(index);
  if (keys.length > MAX_MEDIA_INDEX_ENTRIES) {
    const sorted = keys.sort(
      (a, b) => new Date(index[a]?.savedAt ?? 0).getTime() - new Date(index[b]?.savedAt ?? 0).getTime()
    );
    const dropCount = keys.length - MAX_MEDIA_INDEX_ENTRIES;
    for (let i = 0; i < dropCount; i += 1) {
      delete index[sorted[i]!];
    }
  }
  const file = getIndexFile(accountId);
  file.writeSync(JSON.stringify(index));
}

export function getIndexedLocalMedia(
  fileId: string,
  accountId?: string | null
): IndexedLocalMedia | null {
  if (!fileId) return null;
  const index = readMediaIndex(accountId);
  const entry = index[fileId];
  if (!entry) return null;
  if (!localFileExists(entry.uri) || getLocalFileSize(entry.uri) <= 0) {
    return null;
  }
  return entry;
}

export function recordIndexedLocalMedia(
  fileId: string,
  entry: IndexedLocalMedia,
  accountId?: string | null
): void {
  if (!fileId) return;
  try {
    const index = readMediaIndex(accountId);
    index[fileId] = entry;
    writeMediaIndex(index, accountId);
  } catch {
    // Index is an optimization; never fail media commit if metadata write fails.
  }
}

export function removeIndexedLocalMedia(fileId: string, accountId?: string | null): void {
  if (!fileId) return;
  try {
    const index = readMediaIndex(accountId);
    if (fileId in index) {
      delete index[fileId];
      writeMediaIndex(index, accountId);
    }
  } catch {
    // Ignore cleanup errors.
  }
}

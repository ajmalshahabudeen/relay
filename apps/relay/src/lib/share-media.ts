import { Directory, File, Paths } from 'expo-file-system';
import type { ResolvedSharePayload } from 'expo-sharing';
import { Platform } from 'react-native';

import { parseRelayDeepLink, type ParsedDeepLink } from '@/lib/deep-link';
import type { MessageKind } from '@/types/relay';

export type PersistedSharedFile = {
  uri: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
};

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? raw;
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_');
  return cleaned.slice(0, 96) || `shared-${Date.now()}`;
}

function extensionFromMime(mime: string | null | undefined): string {
  if (!mime) return '';
  const m = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  switch (m) {
    case 'image/jpeg':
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
      return '.m4a';
    case 'audio/ogg':
      return '.ogg';
    case 'audio/wav':
      return '.wav';
    case 'application/pdf':
      return '.pdf';
    case 'text/plain':
      return '.txt';
    default:
      return '';
  }
}

export function payloadToMessageKind(payload: ResolvedSharePayload): MessageKind {
  switch (payload.contentType) {
    case 'image':
      return 'image';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    case 'file':
      return 'document';
    default: {
      if (payload.shareType === 'image') return 'image';
      if (payload.shareType === 'video') return 'video';
      if (payload.shareType === 'audio') return 'audio';
      if (payload.shareType === 'file') return 'document';
      return 'text';
    }
  }
}

export function isMediaSharePayload(payload: ResolvedSharePayload): boolean {
  const kind = payloadToMessageKind(payload);
  return kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'document';
}

export function extractShareText(payloads: ResolvedSharePayload[]): string {
  const parts: string[] = [];
  const seen = new Set<string>();

  for (const p of payloads) {
    if (isMediaSharePayload(p)) continue;
    const candidate =
      p.contentType === 'website'
        ? (p.contentUri || p.value || '').trim()
        : (p.value || '').trim();
    if (!candidate) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    parts.push(candidate);
  }

  return parts.join('\n\n');
}

export function findSharedInviteLink(payloads: ResolvedSharePayload[]): ParsedDeepLink | null {
  for (const p of payloads) {
    if (isMediaSharePayload(p)) continue;
    const raw = (p.contentType === 'website' ? p.contentUri || p.value : p.value)?.trim() ?? '';
    if (!raw) continue;
    const parsed = parseRelayDeepLink(raw);
    if (
      parsed.kind === 'group-invite' ||
      parsed.kind === 'user-invite' ||
      parsed.kind === 'user-id-invite'
    ) {
      return parsed;
    }
    const urlMatch = raw.match(/(relay:\/\/[^\s<>()]+|https?:\/\/[^\s<>()]+)/i);
    if (urlMatch?.[1]) {
      const nested = parseRelayDeepLink(urlMatch[1]);
      if (
        nested.kind === 'group-invite' ||
        nested.kind === 'user-invite' ||
        nested.kind === 'user-id-invite'
      ) {
        return nested;
      }
    }
  }
  return null;
}

export async function persistSharedFile(payload: ResolvedSharePayload): Promise<PersistedSharedFile> {
  const sourceUri = payload.contentUri || payload.value || '';
  const mimeType = payload.contentMimeType || payload.mimeType || 'application/octet-stream';
  let fileName = sanitizeFileName(payload.originalName || sourceUri || `shared-${Date.now()}`);
  if (!fileName.includes('.')) {
    fileName += extensionFromMime(mimeType);
  }
  const sizeBytes = payload.contentSize ?? 0;

  if (Platform.OS === 'web' || !sourceUri) {
    return { uri: sourceUri, fileName, mimeType, sizeBytes };
  }

  try {
    const dir = new Directory(Paths.document, 'shared-media');
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const targetName = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${fileName}`;
    const sourceFile = new File(sourceUri);
    const destFile = new File(dir, targetName);
    await sourceFile.copy(destFile);
    return {
      uri: destFile.uri,
      fileName,
      mimeType,
      sizeBytes: sizeBytes || destFile.size || 0,
    };
  } catch {
    // Fallback to original URI if platform restricts copying from the source provider.
    return { uri: sourceUri, fileName, mimeType, sizeBytes };
  }
}

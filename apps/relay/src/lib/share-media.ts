import type { ResolvedSharePayload } from 'expo-sharing';

import { parseRelayDeepLink, type ParsedDeepLink } from '@/lib/deep-link';
import {
  extensionFromMime,
  persistLocalMedia,
  sanitizeFileName,
} from '@/lib/relay-folders';
import type { MessageKind } from '@/types/relay';

export type PersistedSharedFile = {
  uri: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
};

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

/**
 * Copies a shared file from the ephemeral OS share cache into Relay's persistent
 * atomic folder hierarchy (`Relay/Media/.../Sent/`) BEFORE `clearSharedPayloads()`.
 *
 * Intentionally throws if persistence fails instead of silently falling back to a
 * volatile share-cache URI that gets deleted right after this call.
 */
export async function persistSharedFile(payload: ResolvedSharePayload): Promise<PersistedSharedFile> {
  const sourceUri = (payload.contentUri || payload.value || '').trim();
  if (!sourceUri) {
    throw new Error('Shared file did not include a readable local URI.');
  }

  const kind = payloadToMessageKind(payload);
  const mimeType = payload.contentMimeType || payload.mimeType || 'application/octet-stream';
  let fileName = sanitizeFileName(payload.originalName || sourceUri || `shared-${Date.now()}`);
  if (!fileName.includes('.')) {
    fileName += extensionFromMime(mimeType);
  }
  const sizeBytes = payload.contentSize && payload.contentSize > 0 ? payload.contentSize : undefined;

  const persisted = await persistLocalMedia(sourceUri, kind, {
    direction: 'outgoing',
    isPrivate: true,
    fileName,
    mimeType,
    expectedSize: sizeBytes,
  });

  return {
    uri: persisted.uri,
    fileName: persisted.originalName,
    mimeType: persisted.mimeType,
    sizeBytes: persisted.sizeBytes,
    sha256: persisted.sha256,
  };
}

import type { AttachmentMeta, ChatMessage, Conversation, RelayUser } from '@/types/relay';

export function getInitials(name: string | null | undefined, fallback = 'R'): string {
  const clean = (name ?? '').trim();
  if (!clean) return fallback;
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

const AVATAR_TONES = [
  '#233D0B',
  '#1C2C3A',
  '#2E223B',
  '#3A2520',
  '#1E332B',
  '#2E2D1D',
];

export function getAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length] ?? '#233D0B';
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatConversationTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatDateSeparator(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

export function formatLastSeen(iso: string | null | undefined): string {
  if (!iso) return 'Offline';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Offline';
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMin < 1) return 'Last seen just now';
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  return `Last seen ${formatConversationTime(iso)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDisappearingLabel(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return 'Off';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export function getConversationDisplayTitle(
  conv: Conversation,
  currentUserId: string | undefined
): string {
  if (conv.kind === 'self') return conv.title || 'Saved Notes';
  if (conv.kind === 'group') return conv.title || 'Group Chat';
  const peer = conv.members.find((m) => m.userId !== currentUserId)?.user;
  return peer?.name || peer?.displayUsername || conv.title || 'Direct Chat';
}

export function getConversationPeer(
  conv: Conversation,
  currentUserId: string | undefined
): RelayUser | null {
  if (conv.kind !== 'direct') return null;
  return conv.members.find((m) => m.userId !== currentUserId)?.user ?? null;
}

export function getMessagePreview(msg: ChatMessage | null): string {
  if (!msg) return 'No messages yet';
  if (msg.deletedForEveryoneAt) return 'This message was deleted';
  switch (msg.kind) {
    case 'image':
      return msg.body ? `Photo · ${msg.body}` : 'Photo';
    case 'video':
      return msg.body ? `Video · ${msg.body}` : 'Video';
    case 'voice':
      return 'Voice note';
    case 'audio':
      return 'Audio clip';
    case 'document': {
      try {
        const meta = msg.attachmentJson ? (JSON.parse(msg.attachmentJson) as AttachmentMeta) : null;
        return meta?.fileName ? `File · ${meta.fileName}` : 'Document';
      } catch {
        return 'Document';
      }
    }
    case 'contact':
      return 'Contact card';
    case 'sticker':
      return msg.body || 'Sticker';
    case 'gif':
      return msg.body || 'GIF';
    case 'poll':
      try {
        const p = msg.pollJson ? (JSON.parse(msg.pollJson) as { question?: string }) : null;
        return p?.question ? `Poll · ${p.question}` : 'Poll';
      } catch {
        return 'Poll';
      }
    default:
      return msg.body || '';
  }
}

export function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>()]+/i);
  return match ? match[0] : null;
}

export type TextSegment = {
  type: 'text' | 'bold' | 'italic' | 'strike' | 'code' | 'url';
  value: string;
};

export function parseRichMessage(input: string): TextSegment[] {
  if (!input) return [];
  const tokenRe = /((?:https?|relay):\/\/[^\s<>()]+|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('relay://')) {
      segments.push({ type: 'url', value: raw });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      segments.push({ type: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      segments.push({ type: 'bold', value: raw.slice(1, -1) });
    } else if (raw.startsWith('_') && raw.endsWith('_')) {
      segments.push({ type: 'italic', value: raw.slice(1, -1) });
    } else if (raw.startsWith('~') && raw.endsWith('~')) {
      segments.push({ type: 'strike', value: raw.slice(1, -1) });
    } else {
      segments.push({ type: 'text', value: raw });
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < input.length) {
    segments.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

export function isValidUsername(raw: string): boolean {
  return /^[a-zA-Z0-9._-]{3,32}$/.test(raw.trim());
}

export function generateClientId(prefix = 'msg'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  const extra = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}${rand}${extra}`;
}

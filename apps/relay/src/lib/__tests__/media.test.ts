// @ts-expect-error -- bun:test types are provided by Bun runtime (@types/bun not installed in apps/relay yet)
import { beforeEach, describe, expect, mock, test } from 'bun:test';

// Mock React Native & Expo native modules before importing Relay modules in Bun runtime.
mock.module('react-native', () => ({
  Platform: {
    OS: 'web',
    Version: 0,
    select: (spec: Record<string, unknown>) => spec.web ?? spec.default,
  },
}));

mock.module('expo-crypto', () => ({
  CryptoDigestAlgorithm: {
    SHA256: 'SHA-256',
    SHA1: 'SHA-1',
    SHA384: 'SHA-384',
    SHA512: 'SHA-512',
    MD5: 'MD5',
  },
  digest: async (algorithm: string, data: BufferSource) => {
    return globalThis.crypto.subtle.digest(algorithm, data);
  },
}));

mock.module('expo-file-system', () => ({
  File: class MockFile {
    uri: string;
    size = 0;
    exists = false;
    constructor(...parts: unknown[]) {
      this.uri = parts.map(String).join('/');
    }
    async bytes() {
      return new Uint8Array();
    }
  },
  Directory: class MockDirectory {},
  Paths: { document: '/mock-doc', cache: '/mock-cache' },
}));

const cipher = await import('@/lib/cipher');
const foldersWeb = await import('@/lib/relay-folders.web');

mock.module('@/lib/relay-folders', () => foldersWeb);
const shareMedia = await import('@/lib/share-media');

const HELLO_SHA256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';

describe('cipher.ts', () => {
  beforeEach(() => {
    cipher.resetCipherProvider();
  });

  test('TransportOnlyCipher honestly reports transport_only and non-E2EE', async () => {
    const msgCipher = cipher.getActiveMessageCipher();
    const attCipher = cipher.getActiveAttachmentCipher();
    const meta = cipher.getActiveCipherMetadata();

    expect(msgCipher.encryptionMode).toBe('transport_only');
    expect(attCipher.encryptionMode).toBe('transport_only');
    expect(meta.isEndToEndEncrypted).toBe(false);
    expect(cipher.isEndToEndEncrypted('transport_only')).toBe(false);
    expect(cipher.isEndToEndEncrypted('e2ee_future')).toBe(true);

    const env = await msgCipher.encryptMessage('hello relay', { conversationId: 'c1' });
    expect(env.encryptionMode).toBe('transport_only');
    expect(env.ciphertext).toBe('hello relay');
    expect(await msgCipher.decryptMessage(env, { conversationId: 'c1' })).toBe('hello relay');

    await expect(
      msgCipher.decryptMessage(
        { ciphertext: 'x', encryptionMode: 'e2ee_future', version: 1 },
        { conversationId: 'c1' }
      )
    ).rejects.toThrow(/TransportOnlyCipher/);
  });

  test('bytesToHex / hexToBytes roundtrip and invalid hex rejection', () => {
    const sample = new Uint8Array([0, 1, 15, 16, 171, 255]);
    const hex = cipher.bytesToHex(sample);
    expect(hex).toBe('00010f10abff');
    expect(Array.from(cipher.hexToBytes(hex))).toEqual(Array.from(sample));
    expect(() => cipher.hexToBytes('abc')).toThrow();
    expect(() => cipher.hexToBytes('zzzz')).toThrow();
  });

  test('computeBytesSha256 matches known SHA-256 vector', async () => {
    const encoded = new TextEncoder().encode('hello');
    const digest = await cipher.computeBytesSha256(encoded);
    expect(digest).toBe(HELLO_SHA256);
    expect(await cipher.computeBytesSha256(encoded.buffer)).toBe(HELLO_SHA256);
  });
});

describe('relay-folders.web.ts', () => {
  beforeEach(async () => {
    await foldersWeb.clearAccountRelayFiles('acct-a');
    await foldersWeb.clearAccountRelayFiles('acct-b');
    await foldersWeb.clearAccountRelayFiles(null);
    foldersWeb.setActiveRelayAccount(null);
  });

  test('buildRelayFileName produces WhatsApp-style Relay prefixes & extensions', () => {
    const date = new Date(Date.UTC(2026, 11, 26));
    expect(foldersWeb.buildRelayFileName('image', '.jpg', date)).toMatch(/^IMG-20261226-RL\d{4}\.jpg$/);
    expect(foldersWeb.buildRelayFileName('video', 'mp4', date)).toMatch(/^VID-20261226-RL\d{4}\.mp4$/);
    expect(foldersWeb.buildRelayFileName('audio', '.mp3', date)).toMatch(/^AUD-20261226-RL\d{4}\.mp3$/);
    expect(foldersWeb.buildRelayFileName('voice', undefined, date)).toMatch(/^PTT-20261226-RL\d{4}\.m4a$/);
    expect(foldersWeb.buildRelayFileName('document', '.pdf', date)).toMatch(/^DOC-20261226-RL\d{4}\.pdf$/);
    expect(foldersWeb.buildRelayFileName('sticker', undefined, date)).toMatch(/^STK-20261226-RL\d{4}\.webp$/);
    expect(foldersWeb.buildRelayFileName('gif', undefined, date)).toMatch(/^GIF-20261226-RL\d{4}\.mp4$/);
  });

  test('getIsoWeekFolder computes ISO-8601 YYYYWW correctly', () => {
    expect(foldersWeb.getIsoWeekFolder(new Date(Date.UTC(2026, 0, 1)))).toBe('202601');
    expect(foldersWeb.getIsoWeekFolder(new Date(Date.UTC(2025, 0, 1)))).toBe('202501');
    expect(foldersWeb.getIsoWeekFolder(new Date(Date.UTC(2024, 11, 31)))).toBe('202501');
  });

  test('sanitizeFileName, extensionFromMime, and mimeFromExtension normalize safely', () => {
    expect(foldersWeb.sanitizeFileName('../../evil/my photo (1).jpg?token=123')).toBe('my_photo_1_.jpg');
    expect(foldersWeb.extensionFromMime('image/jpeg')).toBe('.jpg');
    expect(foldersWeb.extensionFromMime('audio/m4a; codecs=aac')).toBe('.m4a');
    expect(foldersWeb.extensionFromMime('application/pdf')).toBe('.pdf');
    expect(foldersWeb.mimeFromExtension('notes.pdf')).toBe('application/pdf');
    expect(foldersWeb.mimeFromExtension('clip.mp4')).toBe('video/mp4');
    expect(foldersWeb.mimeFromExtension('unknown.xyz')).toBe('application/octet-stream');
  });

  test('resolveTargetDir handles hierarchy, Sent/Private, Voice YYYYWW, Statuses, and accounts', () => {
    foldersWeb.setActiveRelayAccount('acct-a');
    const date = new Date(Date.UTC(2026, 0, 8)); // ISO week 202602

    expect(foldersWeb.resolveTargetDir('image', { direction: 'outgoing' })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Images/Sent'
    );
    expect(foldersWeb.resolveTargetDir('image', { direction: 'incoming', isPrivate: true })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Images/Private'
    );
    expect(foldersWeb.resolveTargetDir('video', { direction: 'incoming' })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Video'
    );
    expect(foldersWeb.resolveTargetDir('voice', { direction: 'incoming', date })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Voice Notes/202602'
    );
    expect(foldersWeb.resolveTargetDir('voice', { direction: 'outgoing', date })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Voice Notes/Sent'
    );
    expect(foldersWeb.resolveTargetDir('sticker', { direction: 'incoming' })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Stickers/Private'
    );
    expect(foldersWeb.resolveTargetDir('image', { direction: 'incoming', isStatus: true })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/.Statuses'
    );
    expect(foldersWeb.resolveTargetDir('profile', { direction: 'incoming' })).toBe(
      'relay-web://Relay/Accounts/acct-a/Media/Relay Profile Photos'
    );
  });

  test('persistLocalMedia, storage usage, sweepRelayCache, and clearAccountRelayFiles work end-to-end', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const sourceUrl = URL.createObjectURL(blob);

    try {
      foldersWeb.setActiveRelayAccount('acct-a');
      const saved = await foldersWeb.persistLocalMedia(sourceUrl, 'document', {
        direction: 'outgoing',
        fileName: 'hello.txt',
        mimeType: 'text/plain',
      });

      expect(saved.sizeBytes).toBe(5);
      expect(saved.sha256).toBe(HELLO_SHA256);
      expect(saved.fileName).toMatch(/^DOC-\d{8}-RL\d{4}\.txt$/);
      expect(foldersWeb.localFileExists(saved.uri)).toBe(true);
      expect(foldersWeb.getLocalFileSize(saved.uri)).toBe(5);

      const usageA = await foldersWeb.getRelayStorageUsage('acct-a');
      expect(usageA.totalBytes).toBe(5);
      expect(usageA.filesCount).toBe(1);
      expect(usageA.folders.documents).toBe(5);

      const usageB = await foldersWeb.getRelayStorageUsage('acct-b');
      expect(usageB.totalBytes).toBe(0);

      // SHA-256 mismatch rejects cleanly.
      await expect(
        foldersWeb.persistLocalMedia(sourceUrl, 'document', {
          expectedSha256: '0'.repeat(64),
        })
      ).rejects.toThrow(/SHA-256/);

      const sweep = await foldersWeb.sweepRelayCache({ maxAgeHours: 0, accountId: 'acct-a' });
      expect(sweep.deletedFiles).toBe(0); // Persisted Media/ documents are never swept as cache.

      const cleared = await foldersWeb.clearAccountRelayFiles('acct-a');
      expect(cleared.ok).toBe(true);
      expect(cleared.freedBytes).toBe(5);

      const afterClear = await foldersWeb.getRelayStorageUsage('acct-a');
      expect(afterClear.totalBytes).toBe(0);
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  });
});

describe('share-media.ts', () => {
  test('payloadToMessageKind and isMediaSharePayload map share payloads accurately', () => {
    const img = { shareType: 'image', contentType: 'image', value: 'file:///a.jpg' };
    const vid = { shareType: 'video', contentType: 'video', value: 'file:///a.mp4' };
    const aud = { shareType: 'audio', contentType: 'audio', value: 'file:///a.m4a' };
    const doc = { shareType: 'file', contentType: 'file', value: 'file:///a.pdf' };
    const txt = { shareType: 'text', contentType: 'text', value: 'hi' };

    expect(shareMedia.payloadToMessageKind(img as never)).toBe('image');
    expect(shareMedia.payloadToMessageKind(vid as never)).toBe('video');
    expect(shareMedia.payloadToMessageKind(aud as never)).toBe('audio');
    expect(shareMedia.payloadToMessageKind(doc as never)).toBe('document');
    expect(shareMedia.payloadToMessageKind(txt as never)).toBe('text');

    expect(shareMedia.isMediaSharePayload(img as never)).toBe(true);
    expect(shareMedia.isMediaSharePayload(txt as never)).toBe(false);
  });

  test('extractShareText deduplicates text/websites and ignores media payloads', () => {
    const extracted = shareMedia.extractShareText([
      { shareType: 'text', contentType: 'text', value: 'Hello world' },
      { shareType: 'text', contentType: 'text', value: 'Hello world' },
      { shareType: 'website', contentType: 'website', contentUri: 'https://example.com', value: '' },
      { shareType: 'image', contentType: 'image', contentUri: 'file:///photo.jpg', value: '' },
    ] as never);

    expect(extracted).toBe('Hello world\n\nhttps://example.com');
  });

  test('findSharedInviteLink detects Relay group and user invite links', () => {
    const groupInvite = shareMedia.findSharedInviteLink([
      { shareType: 'text', contentType: 'text', value: 'Join us: relay://join/ABC12345' },
    ] as never);
    expect(groupInvite?.kind).toBe('group-invite');

    const userInvite = shareMedia.findSharedInviteLink([
      { shareType: 'website', contentType: 'website', contentUri: 'relay://u/alice', value: '' },
    ] as never);
    expect(userInvite?.kind).toBe('user-invite');

    const none = shareMedia.findSharedInviteLink([
      { shareType: 'text', contentType: 'text', value: 'Just a regular message' },
    ] as never);
    expect(none).toBeNull();
  });
});

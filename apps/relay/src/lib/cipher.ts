import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

/**
 * Encryption mode advertised by the active cipher provider.
 *
 * Per `relay-system-design.txt` §4, transport security (HTTPS/WSS) is NOT
 * end-to-end encryption. Do NOT invent homegrown crypto or advertise E2EE
 * until a vetted, independently reviewed protocol is integrated natively.
 */
export type EncryptionMode = 'transport_only' | 'e2ee_future';

export interface CipherMetadata {
  readonly mode: EncryptionMode;
  readonly isEndToEndEncrypted: boolean;
  readonly label: string;
  readonly detail: string;
  readonly version: number;
}

export interface MessageEnvelope {
  readonly ciphertext: string;
  readonly encryptionMode: EncryptionMode;
  readonly version: number;
  readonly header?: Record<string, unknown>;
}

export interface MessageCipher {
  readonly encryptionMode: EncryptionMode;
  readonly version: number;
  readonly metadata: CipherMetadata;
  encryptMessage(plaintext: string, context: { conversationId: string; senderId?: string }): Promise<MessageEnvelope>;
  decryptMessage(envelope: MessageEnvelope, context: { conversationId: string; senderId?: string }): Promise<string>;
}

export interface AttachmentEncryptionResult {
  readonly uri: string;
  readonly encryptionMode: EncryptionMode;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly version: number;
  readonly keyMaterialRef?: string;
}

export interface AttachmentCipher {
  readonly encryptionMode: EncryptionMode;
  readonly version: number;
  readonly metadata: CipherMetadata;
  encryptAttachment(
    localUri: string,
    context: { conversationId: string; mimeType?: string }
  ): Promise<AttachmentEncryptionResult>;
  decryptAttachment(
    localUri: string,
    context: {
      conversationId: string;
      expectedSha256?: string;
      keyMaterialRef?: string;
    }
  ): Promise<{ uri: string; sha256: string; verified: boolean }>;
}

export interface CipherProvider {
  readonly message: MessageCipher;
  readonly attachment: AttachmentCipher;
}

const TRANSPORT_ONLY_METADATA: CipherMetadata = Object.freeze({
  mode: 'transport_only',
  isEndToEndEncrypted: false,
  label: 'Transport encryption only',
  detail:
    'Messages and attachments are protected in transit over HTTPS/WSS. End-to-end encryption is not enabled on this build.',
  version: 1,
});

function toArrayBufferView(bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function bytesToHex(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  let out = '';
  for (let i = 0; i < view.length; i += 1) {
    out += view[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error('Invalid hexadecimal string.');
  }
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function isEndToEndEncrypted(mode: EncryptionMode): boolean {
  return mode === 'e2ee_future';
}

export async function computeBytesSha256(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const input = toArrayBufferView(bytes);
  try {
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, input);
    return bytesToHex(digest).toLowerCase();
  } catch (err) {
    if (Platform.OS === 'web' && typeof globalThis.crypto?.subtle?.digest === 'function') {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
      return bytesToHex(digest).toLowerCase();
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `SHA-256 hashing is unavailable in this environment (on web, HTTPS is required): ${detail}`
    );
  }
}

export async function computeFileSha256(uri: string): Promise<string> {
  if (!uri || !uri.trim()) {
    throw new Error('Cannot compute SHA-256 of an empty URI.');
  }

  if (Platform.OS === 'web') {
    const response = await fetch(uri);
    if (!response.ok) {
      throw new Error(`Unable to read local file for hashing (${response.status}).`);
    }
    const buffer = await response.arrayBuffer();
    return computeBytesSha256(buffer);
  }

  const file = new File(uri);
  // Prefer Expo FileSystem v58 streaming native digest to avoid loading large videos into JS memory.
  if (typeof file.digest === 'function') {
    try {
      const digest = await file.digest('SHA-256');
      if (digest && /^[0-9a-f]{64}$/i.test(digest)) {
        return digest.toLowerCase();
      }
    } catch {
      // Some SAF content:// URIs reject native digest; fall back to expo-crypto over bytes.
    }
  }

  const bytes = await file.bytes();
  return computeBytesSha256(bytes);
}

export async function verifyFileSha256(
  uri: string,
  expectedSha256: string
): Promise<{ ok: boolean; actualSha256: string }> {
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  const actualSha256 = await computeFileSha256(uri);
  return {
    ok: actualSha256 === normalizedExpected,
    actualSha256,
  };
}

/**
 * Honest pass-through cipher that relies strictly on HTTPS/WSS transport security.
 * It performs NO custom encryption and MUST always report `isEndToEndEncrypted: false`.
 */
export class TransportOnlyCipher implements MessageCipher, AttachmentCipher {
  readonly encryptionMode: EncryptionMode = 'transport_only';
  readonly version = 1;
  readonly metadata: CipherMetadata = TRANSPORT_ONLY_METADATA;

  async encryptMessage(plaintext: string): Promise<MessageEnvelope> {
    return {
      ciphertext: plaintext,
      encryptionMode: this.encryptionMode,
      version: this.version,
    };
  }

  async decryptMessage(envelope: MessageEnvelope): Promise<string> {
    if (envelope.encryptionMode !== 'transport_only') {
      throw new Error(
        `Cannot decrypt message with mode "${envelope.encryptionMode}" using TransportOnlyCipher.`
      );
    }
    return envelope.ciphertext;
  }

  async encryptAttachment(localUri: string): Promise<AttachmentEncryptionResult> {
    const sha256 = await computeFileSha256(localUri);
    let sizeBytes = 0;
    if (Platform.OS === 'web') {
      const res = await fetch(localUri);
      const blob = await res.blob();
      sizeBytes = blob.size;
    } else {
      const file = new File(localUri);
      sizeBytes = file.size || 0;
    }
    return {
      uri: localUri,
      encryptionMode: this.encryptionMode,
      sha256,
      sizeBytes,
      version: this.version,
    };
  }

  async decryptAttachment(
    localUri: string,
    context: { conversationId: string; expectedSha256?: string; keyMaterialRef?: string }
  ): Promise<{ uri: string; sha256: string; verified: boolean }> {
    const actualSha256 = await computeFileSha256(localUri);
    const verified = context.expectedSha256
      ? actualSha256 === context.expectedSha256.trim().toLowerCase()
      : true;
    return {
      uri: localUri,
      sha256: actualSha256,
      verified,
    };
  }
}

const defaultCipher = new TransportOnlyCipher();
let activeProvider: CipherProvider = {
  message: defaultCipher,
  attachment: defaultCipher,
};

export function setCipherProvider(provider: CipherProvider): void {
  activeProvider = provider;
}

export function resetCipherProvider(): void {
  activeProvider = {
    message: defaultCipher,
    attachment: defaultCipher,
  };
}

export function getActiveMessageCipher(): MessageCipher {
  return activeProvider.message;
}

export function getActiveAttachmentCipher(): AttachmentCipher {
  return activeProvider.attachment;
}

export function getActiveCipherMetadata(): CipherMetadata {
  return activeProvider.message.metadata;
}

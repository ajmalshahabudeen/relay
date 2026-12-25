export type StorageProviderKind = "s3" | "r2" | "gdrive" | "telegram";

export type StorageStatus =
  | "connected"
  | "pending"
  | "awaiting_code"
  | "awaiting_password"
  | "error"
  | "disabled";

export type StoragePublicMeta = {
  endpointUrl?: string | null;
  region?: string | null;
  bucket?: string | null;
  prefix?: string | null;
  forcePathStyle?: boolean;
  accessKeyMasked?: string | null;
  accountIdMasked?: string | null;
  hasUsageApiToken?: boolean;
  metricsSource?: string;
  metricsTruncated?: boolean;
  authMode?: "oauth" | "service_account";
  accountEmail?: string | null;
  displayName?: string | null;
  folderId?: string | null;
  folderName?: string | null;
  userId?: string | null;
  firstName?: string | null;
  username?: string | null;
  phoneMasked?: string | null;
  twoFactorHint?: string | null;
  targetPeerId?: string | null;
  targetPeerTitle?: string | null;
  targetPeerKind?: "saved" | "channel" | "group" | null;
  targetUsername?: string | null;
  perFileLimit?: string | null;
};

export type StorageProviderItem = {
  id: string;
  name: string;
  provider: StorageProviderKind;
  isEnabled: boolean;
  isDefault: boolean;
  status: StorageStatus;
  lastError: string | null;
  publicMeta: StoragePublicMeta;
  usedBytes: string | null;
  totalBytes: string | null;
  objectCount: number | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
  createdById: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type StorageSummary = {
  totalConnections: number;
  connectedConnections: number;
  errorConnections: number;
  usedBytes: string;
  knownCapacityBytes: string | null;
  hasUnlimited: boolean;
  objectCount: number;
  byProvider: Record<StorageProviderKind, number>;
};

export type StorageListResponse = {
  items: StorageProviderItem[];
  summary: StorageSummary;
};

export type TelegramDialogOption = {
  peerId: string;
  title: string;
  kind: "saved" | "channel" | "group";
  username: string | null;
  accessHash: string | null;
};

export type BucketObjectItem = {
  key: string;
  sizeBytes: string;
  lastModified: string | null;
};

export const PROVIDER_META: Record<
  StorageProviderKind,
  { label: string; shortLabel: string; description: string; quotaNote: string }
> = {
  r2: {
    label: "Cloudflare R2",
    shortLabel: "R2",
    description: "Zero-egress S3-compatible object storage.",
    quotaNote: "10 GiB free tier, then pay-as-you-go.",
  },
  s3: {
    label: "S3-Compatible",
    shortLabel: "S3",
    description: "AWS S3, MinIO, Backblaze B2, Wasabi, or Spaces.",
    quotaNote: "Connect any endpoint and bucket.",
  },
  gdrive: {
    label: "Google Drive",
    shortLabel: "Drive",
    description: "Personal Drive (OAuth) or Shared Drive (Service Account).",
    quotaNote: "Reads live Drive storage quota.",
  },
  telegram: {
    label: "Telegram",
    shortLabel: "Telegram",
    description: "MTProto session storing chat media inside a private channel.",
    quotaNote: "Unlimited total space (2–4 GiB per file).",
  },
};

export function formatBytes(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const bytes = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024))
  );
  const scaled = bytes / Math.pow(1024, idx);
  return `${scaled >= 100 || idx === 0 ? scaled.toFixed(0) : scaled.toFixed(scaled >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function getUsagePercent(
  usedBytes: string | null,
  totalBytes: string | null
): number | null {
  if (!usedBytes || !totalBytes) return null;
  const used = Number(usedBytes);
  const total = Number(totalBytes);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

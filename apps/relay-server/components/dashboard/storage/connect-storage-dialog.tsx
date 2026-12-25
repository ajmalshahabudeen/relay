"use client";

import { useEffect, useState } from "react";
import {
  CloudIcon,
  GoogleDriveLogoIcon,
  HardDrivesIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import { Textarea } from "@workspace/ui/components/textarea";
import { cn } from "@workspace/ui/lib/utils";
import type {
  StorageProviderItem,
  StorageProviderKind,
  TelegramDialogOption,
} from "@/lib/storage-types";

type TgStep = "credentials" | "code" | "password" | "channel";

const TEN_GIB = 10 * 1024 * 1024 * 1024;

export function ConnectStorageDialog({
  isOpen,
  initialProvider = "r2",
  resumeTelegramItem,
  onOpenChange,
  onSaved,
}: {
  isOpen: boolean;
  initialProvider?: StorageProviderKind;
  resumeTelegramItem?: StorageProviderItem | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (item: StorageProviderItem) => void;
}) {
  const [provider, setProvider] = useState<StorageProviderKind>(initialProvider);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Shared
  const [name, setName] = useState("");
  const [isDefault, setIsDefault] = useState(false);

  // R2 fields
  const [r2AccountId, setR2AccountId] = useState("");
  const [r2Bucket, setR2Bucket] = useState("");
  const [r2AccessKey, setR2AccessKey] = useState("");
  const [r2SecretKey, setR2SecretKey] = useState("");
  const [r2ApiToken, setR2ApiToken] = useState("");
  const [r2Prefix, setR2Prefix] = useState("");
  const [r2QuotaGb, setR2QuotaGb] = useState("10");

  // S3 fields
  const [s3Endpoint, setS3Endpoint] = useState("");
  const [s3Region, setS3Region] = useState("us-east-1");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3AccessKey, setS3AccessKey] = useState("");
  const [s3SecretKey, setS3SecretKey] = useState("");
  const [s3Prefix, setS3Prefix] = useState("");
  const [s3ForcePath, setS3ForcePath] = useState(true);
  const [s3QuotaGb, setS3QuotaGb] = useState("");

  // Google Drive fields
  const [gdAuthMode, setGdAuthMode] = useState<"oauth" | "service_account">(
    "oauth"
  );
  const [gdClientId, setGdClientId] = useState("");
  const [gdClientSecret, setGdClientSecret] = useState("");
  const [gdRefreshToken, setGdRefreshToken] = useState("");
  const [gdServiceJson, setGdServiceJson] = useState("");
  const [gdFolderId, setGdFolderId] = useState("");
  const [gdFolderName, setGdFolderName] = useState("Relay Storage");
  const [gdAutoCreate, setGdAutoCreate] = useState(true);

  // Telegram MTProto wizard
  const [tgStep, setTgStep] = useState<TgStep>("credentials");
  const [tgProviderId, setTgProviderId] = useState<string | null>(null);
  const [tgApiId, setTgApiId] = useState("");
  const [tgApiHash, setTgApiHash] = useState("");
  const [tgPhone, setTgPhone] = useState("");
  const [tgCode, setTgCode] = useState("");
  const [tgPassword, setTgPassword] = useState("");
  const [tgHint, setTgHint] = useState<string | null>(null);
  const [tgDialogs, setTgDialogs] = useState<TelegramDialogOption[]>([]);
  const [tgDialogSearch, setTgDialogSearch] = useState("");
  const [tgNewChannelTitle, setTgNewChannelTitle] = useState("Relay Storage");

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);

    if (resumeTelegramItem) {
      setProvider("telegram");
      setTgProviderId(resumeTelegramItem.id);
      setName(resumeTelegramItem.name);
      if (resumeTelegramItem.status === "awaiting_password") {
        setTgStep("password");
        setTgHint(resumeTelegramItem.publicMeta.twoFactorHint || null);
      } else if (resumeTelegramItem.status === "awaiting_code") {
        setTgStep("code");
      } else {
        setTgStep("channel");
        void loadTgDialogs(resumeTelegramItem.id);
      }
      return;
    }

    setProvider(initialProvider);
    setName("");
    setIsDefault(false);
    setR2AccountId("");
    setR2Bucket("");
    setR2AccessKey("");
    setR2SecretKey("");
    setR2ApiToken("");
    setR2Prefix("");
    setR2QuotaGb("10");
    setS3Endpoint("");
    setS3Region("us-east-1");
    setS3Bucket("");
    setS3AccessKey("");
    setS3SecretKey("");
    setS3Prefix("");
    setS3ForcePath(true);
    setS3QuotaGb("");
    setGdAuthMode("oauth");
    setGdClientId("");
    setGdClientSecret("");
    setGdRefreshToken("");
    setGdServiceJson("");
    setGdFolderId("");
    setGdFolderName("Relay Storage");
    setGdAutoCreate(true);
    setTgStep("credentials");
    setTgProviderId(null);
    setTgApiId("");
    setTgApiHash("");
    setTgPhone("");
    setTgCode("");
    setTgPassword("");
    setTgHint(null);
    setTgDialogs([]);
    setTgDialogSearch("");
    setTgNewChannelTitle("Relay Storage");
  }, [initialProvider, isOpen, resumeTelegramItem]);

  const parseQuotaBytes = (gbInput: string): number | null => {
    const trimmed = gbInput.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * 1024 * 1024 * 1024);
  };

  const loadTgDialogs = async (id: string) => {
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(id)}/dialogs`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => null)) as {
        dialogs?: TelegramDialogOption[];
        error?: string;
      } | null;
      if (res.ok && data?.dialogs) {
        setTgDialogs(data.dialogs);
      }
    } catch {
      // Non-fatal; user can create a new channel right away.
    }
  };

  const handleSaveStandard = async (kind: "r2" | "s3" | "gdrive") => {
    setError(null);
    if (!name.trim()) {
      setError("Enter a connection name.");
      return;
    }

    let payload: Record<string, unknown>;
    if (kind === "r2") {
      if (!r2AccountId.trim() || !r2Bucket.trim() || !r2AccessKey.trim() || !r2SecretKey.trim()) {
        setError("Account ID, bucket, access key, and secret key are required.");
        return;
      }
      payload = {
        provider: "r2",
        name: name.trim(),
        accountId: r2AccountId.trim(),
        bucket: r2Bucket.trim(),
        accessKeyId: r2AccessKey.trim(),
        secretAccessKey: r2SecretKey.trim(),
        cloudflareApiToken: r2ApiToken.trim() || null,
        prefix: r2Prefix.trim(),
        quotaBytes: parseQuotaBytes(r2QuotaGb),
        isDefault,
      };
    } else if (kind === "s3") {
      if (!s3Bucket.trim() || !s3AccessKey.trim() || !s3SecretKey.trim()) {
        setError("Bucket, access key, and secret key are required.");
        return;
      }
      payload = {
        provider: "s3",
        name: name.trim(),
        endpointUrl: s3Endpoint.trim() || null,
        region: s3Region.trim() || "us-east-1",
        bucket: s3Bucket.trim(),
        accessKeyId: s3AccessKey.trim(),
        secretAccessKey: s3SecretKey.trim(),
        prefix: s3Prefix.trim(),
        forcePathStyle: s3ForcePath,
        quotaBytes: parseQuotaBytes(s3QuotaGb),
        isDefault,
      };
    } else {
      if (
        gdAuthMode === "oauth" &&
        (!gdClientId.trim() || !gdClientSecret.trim() || !gdRefreshToken.trim())
      ) {
        setError("Client ID, client secret, and refresh token are required.");
        return;
      }
      if (gdAuthMode === "service_account" && !gdServiceJson.trim()) {
        setError("Paste the Google service account JSON credentials.");
        return;
      }
      payload = {
        provider: "gdrive",
        name: name.trim(),
        authMode: gdAuthMode,
        clientId: gdClientId.trim() || null,
        clientSecret: gdClientSecret.trim() || null,
        refreshToken: gdRefreshToken.trim() || null,
        serviceAccountJson: gdServiceJson.trim() || null,
        folderId: gdFolderId.trim() || null,
        folderName: gdFolderName.trim() || "Relay Storage",
        createFolderIfMissing: gdAutoCreate,
        isDefault,
      };
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/storage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Connection test failed.");
        return;
      }
      toast.success(`Connected ${data.item.name}.`);
      onSaved(data.item);
      onOpenChange(false);
    } catch {
      setError("Network error while testing storage connection.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTgStart = async () => {
    setError(null);
    const parsedApiId = Number(tgApiId.trim());
    if (!name.trim()) {
      setError("Enter a connection name.");
      return;
    }
    if (!Number.isInteger(parsedApiId) || parsedApiId <= 0) {
      setError("API ID must be a positive number from my.telegram.org.");
      return;
    }
    if (tgApiHash.trim().length < 16) {
      setError("Enter a valid API Hash from my.telegram.org.");
      return;
    }
    if (!tgPhone.trim().startsWith("+")) {
      setError("Enter phone number in international format (e.g. +14155550132).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/storage/telegram/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          apiId: parsedApiId,
          apiHash: tgApiHash.trim(),
          phone: tgPhone.trim(),
          isDefault,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Failed to send Telegram login code.");
        return;
      }
      setTgProviderId(data.item.id);
      setTgStep("code");
      onSaved(data.item);
      toast.success("Login code sent to Telegram.");
    } catch {
      setError("Network error contacting Telegram backend.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTgVerifyCode = async () => {
    if (!tgProviderId || !tgCode.trim()) {
      setError("Enter the verification code sent to your Telegram app.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(tgProviderId)}/verify-code`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: tgCode.trim() }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        phase?: string;
        hint?: string | null;
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Invalid verification code.");
        return;
      }
      onSaved(data.item);
      if (data.phase === "awaiting_password") {
        setTgHint(data.hint || null);
        setTgStep("password");
        toast.info("Enter your Telegram 2FA password.");
      } else {
        setTgStep("channel");
        await loadTgDialogs(tgProviderId);
        toast.success("Telegram signed in. Select or create a storage channel.");
      }
    } catch {
      setError("Network error verifying Telegram code.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTgVerifyPassword = async () => {
    if (!tgProviderId || !tgPassword) {
      setError("Enter your Telegram 2FA password.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(tgProviderId)}/verify-password`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: tgPassword }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Incorrect 2FA password.");
        return;
      }
      onSaved(data.item);
      setTgStep("channel");
      await loadTgDialogs(tgProviderId);
      toast.success("Telegram verified. Select or create a storage channel.");
    } catch {
      setError("Network error verifying 2FA password.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTgCreateChannel = async () => {
    if (!tgProviderId || !tgNewChannelTitle.trim()) {
      setError("Enter a channel title.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(tgProviderId)}/channels`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: tgNewChannelTitle.trim(),
            about: "Relay Server persistent chat & media storage",
            setAsTarget: true,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem | null;
        channel?: TelegramDialogOption;
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error || "Failed to create storage channel.");
        return;
      }
      if (data?.item) onSaved(data.item);
      toast.success(`Created channel "${data?.channel?.title || tgNewChannelTitle}".`);
      onOpenChange(false);
    } catch {
      setError("Network error creating channel.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTgSelectDialog = async (dialog: TelegramDialogOption) => {
    if (!tgProviderId) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(tgProviderId)}/target`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            peerId: Number(dialog.peerId),
            title: dialog.title,
            kind: dialog.kind,
            username: dialog.username,
            accessHash: dialog.accessHash,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Failed to set target channel.");
        return;
      }
      onSaved(data.item);
      toast.success(`Using "${dialog.title}" for storage.`);
      onOpenChange(false);
    } catch {
      setError("Network error selecting channel.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      className="relay-glass-deep max-h-[90svh] overflow-y-auto border border-white/14 bg-[#0a0a0c] sm:max-w-[560px]"
    >
      <DialogHeader>
        <DialogTitle className="text-lg font-bold text-foreground">
          {resumeTelegramItem ? "Finish Telegram setup" : "Connect storage"}
        </DialogTitle>
        <DialogDescription className="text-xs text-muted-foreground">
          Credentials are encrypted before storing. Add as many accounts or
          buckets as you need.
        </DialogDescription>
      </DialogHeader>

      <Tabs
        selectedKey={provider}
        onSelectionChange={(key) => {
          if (resumeTelegramItem) return;
          setError(null);
          setProvider(key as StorageProviderKind);
        }}
        className="flex flex-col gap-5"
      >
        {!resumeTelegramItem ? (
          <TabsList className="grid w-full grid-cols-4 rounded-full bg-white/5 p-1 ring-1 ring-white/10">
            <TabsTrigger
              id="r2"
              className="gap-1.5 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
            >
              <CloudIcon weight="bold" className="size-3.5" />
              R2
            </TabsTrigger>
            <TabsTrigger
              id="s3"
              className="gap-1.5 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
            >
              <HardDrivesIcon weight="bold" className="size-3.5" />
              S3
            </TabsTrigger>
            <TabsTrigger
              id="gdrive"
              className="gap-1.5 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
            >
              <GoogleDriveLogoIcon weight="bold" className="size-3.5" />
              Drive
            </TabsTrigger>
            <TabsTrigger
              id="telegram"
              className="gap-1.5 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
            >
              <PaperPlaneTiltIcon weight="bold" className="size-3.5" />
              Telegram
            </TabsTrigger>
          </TabsList>
        ) : null}

        {/* Shared name + default row (hidden in Telegram post-start steps) */}
        {!(provider === "telegram" && tgStep !== "credentials") ? (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
              <Label htmlFor="storage-name" className="text-xs text-zinc-300">
                Connection label
              </Label>
              <Input
                id="storage-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
                placeholder={
                  provider === "r2"
                    ? "R2 Primary Chats"
                    : provider === "s3"
                      ? "MinIO Homelab"
                      : provider === "gdrive"
                        ? "Personal Drive"
                        : "TG Vault"
                }
                className="border-white/12 bg-[#0a0a0c]"
              />
            </div>
            <div className="flex items-center gap-2 pb-1.5">
              <Switch
                isSelected={isDefault}
                onChange={setIsDefault}
                aria-label="Set as default storage"
              />
              <span className="text-xs text-zinc-300">Default</span>
            </div>
          </div>
        ) : null}

        {/* Cloudflare R2 */}
        <TabsContent id="r2" className="flex flex-col gap-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Cloudflare Account ID" htmlFor="r2-account">
              <Input
                id="r2-account"
                value={r2AccountId}
                onChange={(e) => setR2AccountId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="32-char hex ID"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Bucket name" htmlFor="r2-bucket">
              <Input
                id="r2-bucket"
                value={r2Bucket}
                onChange={(e) => setR2Bucket(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="relay-chats"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Access Key ID" htmlFor="r2-access">
              <Input
                id="r2-access"
                value={r2AccessKey}
                onChange={(e) => setR2AccessKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Secret Access Key" htmlFor="r2-secret">
              <Input
                id="r2-secret"
                type="password"
                value={r2SecretKey}
                onChange={(e) => setR2SecretKey(e.target.value)}
                autoComplete="new-password"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <Field
            label="Cloudflare API Token (optional — exact usage metrics)"
            htmlFor="r2-api-token"
          >
            <Input
              id="r2-api-token"
              type="password"
              value={r2ApiToken}
              onChange={(e) => setR2ApiToken(e.target.value)}
              autoComplete="new-password"
              placeholder="R2 Read token for bucket usage API"
              className="border-white/12 bg-[#0a0a0c]"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Folder prefix (optional)" htmlFor="r2-prefix">
              <Input
                id="r2-prefix"
                value={r2Prefix}
                onChange={(e) => setR2Prefix(e.target.value)}
                autoComplete="off"
                placeholder="chats/"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Soft quota (GiB, optional)" htmlFor="r2-quota">
              <div className="flex items-center gap-2">
                <Input
                  id="r2-quota"
                  inputMode="decimal"
                  value={r2QuotaGb}
                  onChange={(e) => setR2QuotaGb(e.target.value)}
                  placeholder="10"
                  className="border-white/12 bg-[#0a0a0c]"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onPress={() => setR2QuotaGb(String(TEN_GIB / (1024 ** 3)))}
                  className="h-9 shrink-0 rounded-full border-white/12 bg-white/4 text-[11px]"
                >
                  10G
                </Button>
              </div>
            </Field>
          </div>
          {error ? <ErrorBox message={error} /> : null}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onPress={() => onOpenChange(false)}
              className="rounded-full"
            >
              Cancel
            </Button>
            <Button
              type="button"
              isDisabled={submitting}
              onPress={() => {
                void handleSaveStandard("r2");
              }}
              className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
            >
              {submitting ? <Spinner className="size-3.5" /> : null}
              Test & connect R2
            </Button>
          </DialogFooter>
        </TabsContent>

        {/* S3-Compatible */}
        <TabsContent id="s3" className="flex flex-col gap-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Endpoint URL (blank for AWS S3)"
              htmlFor="s3-endpoint"
            >
              <Input
                id="s3-endpoint"
                value={s3Endpoint}
                onChange={(e) => setS3Endpoint(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://s3.us-west-004.backblazeb2.com"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Region" htmlFor="s3-region">
              <Input
                id="s3-region"
                value={s3Region}
                onChange={(e) => setS3Region(e.target.value)}
                autoComplete="off"
                placeholder="us-east-1"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bucket name" htmlFor="s3-bucket">
              <Input
                id="s3-bucket"
                value={s3Bucket}
                onChange={(e) => setS3Bucket(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Folder prefix (optional)" htmlFor="s3-prefix">
              <Input
                id="s3-prefix"
                value={s3Prefix}
                onChange={(e) => setS3Prefix(e.target.value)}
                autoComplete="off"
                placeholder="relay/"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Access Key ID" htmlFor="s3-access">
              <Input
                id="s3-access"
                value={s3AccessKey}
                onChange={(e) => setS3AccessKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="Secret Access Key" htmlFor="s3-secret">
              <Input
                id="s3-secret"
                type="password"
                value={s3SecretKey}
                onChange={(e) => setS3SecretKey(e.target.value)}
                autoComplete="new-password"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Switch
                isSelected={s3ForcePath}
                onChange={setS3ForcePath}
                aria-label="Use path-style addressing"
              />
              <span className="text-xs text-zinc-300">
                Path-style URLs (recommended for MinIO)
              </span>
            </div>
            <div className="w-36">
              <Field label="Soft quota (GiB)" htmlFor="s3-quota">
                <Input
                  id="s3-quota"
                  inputMode="decimal"
                  value={s3QuotaGb}
                  onChange={(e) => setS3QuotaGb(e.target.value)}
                  placeholder="Optional"
                  className="border-white/12 bg-[#0a0a0c]"
                />
              </Field>
            </div>
          </div>
          {error ? <ErrorBox message={error} /> : null}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onPress={() => onOpenChange(false)}
              className="rounded-full"
            >
              Cancel
            </Button>
            <Button
              type="button"
              isDisabled={submitting}
              onPress={() => {
                void handleSaveStandard("s3");
              }}
              className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
            >
              {submitting ? <Spinner className="size-3.5" /> : null}
              Test & connect S3
            </Button>
          </DialogFooter>
        </TabsContent>

        {/* Google Drive */}
        <TabsContent id="gdrive" className="flex flex-col gap-3.5">
          <div className="grid grid-cols-2 gap-1 rounded-full bg-white/5 p-1 ring-1 ring-white/10">
            <button
              type="button"
              onClick={() => setGdAuthMode("oauth")}
              className={cn(
                "rounded-full py-1.5 text-xs font-semibold transition-colors",
                gdAuthMode === "oauth"
                  ? "bg-white/14 text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              OAuth2 (Personal)
            </button>
            <button
              type="button"
              onClick={() => setGdAuthMode("service_account")}
              className={cn(
                "rounded-full py-1.5 text-xs font-semibold transition-colors",
                gdAuthMode === "service_account"
                  ? "bg-white/14 text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Service Account JSON
            </button>
          </div>

          {gdAuthMode === "oauth" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Client ID" htmlFor="gd-client-id">
                  <Input
                    id="gd-client-id"
                    value={gdClientId}
                    onChange={(e) => setGdClientId(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    className="border-white/12 bg-[#0a0a0c]"
                  />
                </Field>
                <Field label="Client Secret" htmlFor="gd-client-secret">
                  <Input
                    id="gd-client-secret"
                    type="password"
                    value={gdClientSecret}
                    onChange={(e) => setGdClientSecret(e.target.value)}
                    autoComplete="new-password"
                    className="border-white/12 bg-[#0a0a0c]"
                  />
                </Field>
              </div>
              <Field label="Refresh Token" htmlFor="gd-refresh">
                <Input
                  id="gd-refresh"
                  type="password"
                  value={gdRefreshToken}
                  onChange={(e) => setGdRefreshToken(e.target.value)}
                  autoComplete="new-password"
                  placeholder="1//0..."
                  className="border-white/12 bg-[#0a0a0c]"
                />
              </Field>
            </>
          ) : (
            <Field label="Service Account JSON" htmlFor="gd-sa-json">
              <Textarea
                id="gd-sa-json"
                rows={4}
                value={gdServiceJson}
                onChange={(e) => setGdServiceJson(e.target.value)}
                placeholder='{"type":"service_account", ...}'
                className="border-white/12 bg-[#0a0a0c] font-mono text-xs"
              />
            </Field>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Folder ID (optional)" htmlFor="gd-folder-id">
              <Input
                id="gd-folder-id"
                value={gdFolderId}
                onChange={(e) => setGdFolderId(e.target.value)}
                autoComplete="off"
                placeholder="Auto-create if empty"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
            <Field label="New folder name" htmlFor="gd-folder-name">
              <Input
                id="gd-folder-name"
                value={gdFolderName}
                onChange={(e) => setGdFolderName(e.target.value)}
                autoComplete="off"
                className="border-white/12 bg-[#0a0a0c]"
              />
            </Field>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              isSelected={gdAutoCreate}
              onChange={setGdAutoCreate}
              aria-label="Create folder if ID is blank"
            />
            <span className="text-xs text-zinc-300">
              Create folder automatically if Folder ID is blank
            </span>
          </div>

          {error ? <ErrorBox message={error} /> : null}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onPress={() => onOpenChange(false)}
              className="rounded-full"
            >
              Cancel
            </Button>
            <Button
              type="button"
              isDisabled={submitting}
              onPress={() => {
                void handleSaveStandard("gdrive");
              }}
              className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
            >
              {submitting ? <Spinner className="size-3.5" /> : null}
              Test & connect Drive
            </Button>
          </DialogFooter>
        </TabsContent>

        {/* Telegram MTProto */}
        <TabsContent id="telegram" className="flex flex-col gap-3.5">
          {tgStep === "credentials" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="API ID (my.telegram.org)" htmlFor="tg-api-id">
                  <Input
                    id="tg-api-id"
                    inputMode="numeric"
                    value={tgApiId}
                    onChange={(e) => setTgApiId(e.target.value)}
                    autoComplete="off"
                    placeholder="12345678"
                    className="border-white/12 bg-[#0a0a0c]"
                  />
                </Field>
                <Field label="Phone (international)" htmlFor="tg-phone">
                  <Input
                    id="tg-phone"
                    value={tgPhone}
                    onChange={(e) => setTgPhone(e.target.value)}
                    autoComplete="off"
                    placeholder="+14155550132"
                    className="border-white/12 bg-[#0a0a0c]"
                  />
                </Field>
              </div>
              <Field label="API Hash" htmlFor="tg-api-hash">
                <Input
                  id="tg-api-hash"
                  type="password"
                  value={tgApiHash}
                  onChange={(e) => setTgApiHash(e.target.value)}
                  autoComplete="new-password"
                  className="border-white/12 bg-[#0a0a0c]"
                />
              </Field>
              {error ? <ErrorBox message={error} /> : null}
              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onPress={() => onOpenChange(false)}
                  className="rounded-full"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  isDisabled={submitting}
                  onPress={() => {
                    void handleTgStart();
                  }}
                  className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  {submitting ? <Spinner className="size-3.5" /> : null}
                  Send login code
                </Button>
              </DialogFooter>
            </>
          ) : tgStep === "code" ? (
            <>
              <p className="text-xs text-muted-foreground">
                Enter the verification code sent to your Telegram app.
              </p>
              <Field label="Telegram login code" htmlFor="tg-code">
                <Input
                  id="tg-code"
                  inputMode="numeric"
                  value={tgCode}
                  onChange={(e) => setTgCode(e.target.value)}
                  autoComplete="one-time-code"
                  placeholder="12345"
                  className="border-white/12 bg-[#0a0a0c] font-mono tracking-[0.2em]"
                />
              </Field>
              {error ? <ErrorBox message={error} /> : null}
              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onPress={() => onOpenChange(false)}
                  className="rounded-full"
                >
                  Close for now
                </Button>
                <Button
                  type="button"
                  isDisabled={submitting}
                  onPress={() => {
                    void handleTgVerifyCode();
                  }}
                  className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  {submitting ? <Spinner className="size-3.5" /> : null}
                  Verify code
                </Button>
              </DialogFooter>
            </>
          ) : tgStep === "password" ? (
            <>
              <p className="text-xs text-muted-foreground">
                Two-step verification is enabled on this Telegram account
                {tgHint ? ` (hint: ${tgHint})` : ""}.
              </p>
              <Field label="2FA password" htmlFor="tg-2fa-pass">
                <Input
                  id="tg-2fa-pass"
                  type="password"
                  value={tgPassword}
                  onChange={(e) => setTgPassword(e.target.value)}
                  autoComplete="new-password"
                  className="border-white/12 bg-[#0a0a0c]"
                />
              </Field>
              {error ? <ErrorBox message={error} /> : null}
              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onPress={() => onOpenChange(false)}
                  className="rounded-full"
                >
                  Close for now
                </Button>
                <Button
                  type="button"
                  isDisabled={submitting}
                  onPress={() => {
                    void handleTgVerifyPassword();
                  }}
                  className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  {submitting ? <Spinner className="size-3.5" /> : null}
                  Unlock session
                </Button>
              </DialogFooter>
            </>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2 rounded-2xl bg-white/4 p-3.5 ring-1 ring-white/8">
                <Label htmlFor="tg-new-channel" className="text-xs font-semibold text-foreground">
                  Create a new private storage channel
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="tg-new-channel"
                    value={tgNewChannelTitle}
                    onChange={(e) => setTgNewChannelTitle(e.target.value)}
                    placeholder="Relay Storage"
                    className="border-white/12 bg-[#0a0a0c]"
                  />
                  <Button
                    type="button"
                    size="sm"
                    isDisabled={submitting}
                    onPress={() => {
                      void handleTgCreateChannel();
                    }}
                    className="h-9 shrink-0 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground"
                  >
                    <PlusIcon weight="bold" className="size-3.5" />
                    Create
                  </Button>
                </div>
              </div>

              {tgDialogs.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-semibold text-zinc-300">
                    Or pick an existing chat / channel
                  </span>
                  {tgDialogs.length > 6 ? (
                    <Input
                      value={tgDialogSearch}
                      onChange={(e) => setTgDialogSearch(e.target.value)}
                      placeholder="Filter chats and channels…"
                      aria-label="Filter Telegram chats and channels"
                      className="h-8 border-white/12 bg-[#0a0a0c] text-xs"
                    />
                  ) : null}
                  <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pe-1">
                    {tgDialogs
                      .filter((d) => {
                        const q = tgDialogSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          d.title.toLowerCase().includes(q) ||
                          (d.username || "").toLowerCase().includes(q) ||
                          d.kind.toLowerCase().includes(q)
                        );
                      })
                      .map((dialog) => (
                        <button
                          key={dialog.peerId}
                          type="button"
                          disabled={submitting}
                          onClick={() => {
                            void handleTgSelectDialog(dialog);
                          }}
                          className="flex items-center justify-between gap-2 rounded-2xl border border-white/8 bg-white/[0.03] px-3 py-2 text-start text-xs transition-colors hover:border-primary/40 hover:bg-white/[0.06]"
                        >
                          <span className="truncate font-medium text-foreground">
                            {dialog.title}
                          </span>
                          <span className="shrink-0 capitalize text-[11px] text-muted-foreground">
                            {dialog.kind}
                          </span>
                        </button>
                      ))}
                  </div>
                </div>
              ) : null}

              {error ? <ErrorBox message={error} /> : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onPress={() => onOpenChange(false)}
                  className="rounded-full border-white/12"
                >
                  Done (use Saved Messages)
                </Button>
              </DialogFooter>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </Dialog>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-xs text-zinc-300">
        {label}
      </Label>
      {children}
    </div>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-rose-500/20">
      {message}
    </p>
  );
}

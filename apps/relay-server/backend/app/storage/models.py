import json
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

ProviderType = Literal["s3", "r2", "gdrive", "telegram"]
StorageStatus = Literal[
    "connected",
    "pending",
    "awaiting_code",
    "awaiting_password",
    "error",
    "disabled",
]


class S3StorageCreateRequest(BaseModel):
    provider: Literal["s3"] = "s3"
    name: str = Field(min_length=1, max_length=120)
    endpointUrl: str | None = Field(default=None, max_length=500)
    region: str = Field(default="us-east-1", min_length=1, max_length=64)
    bucket: str = Field(min_length=1, max_length=128)
    accessKeyId: str = Field(min_length=1, max_length=256)
    secretAccessKey: str = Field(min_length=1, max_length=512)
    prefix: str = Field(default="", max_length=256)
    forcePathStyle: bool = True
    quotaBytes: int | None = Field(default=None, ge=0)
    isDefault: bool = False
    createdById: str | None = None


class R2StorageCreateRequest(BaseModel):
    provider: Literal["r2"] = "r2"
    name: str = Field(min_length=1, max_length=120)
    accountId: str = Field(min_length=1, max_length=128)
    bucket: str = Field(min_length=1, max_length=128)
    accessKeyId: str = Field(min_length=1, max_length=256)
    secretAccessKey: str = Field(min_length=1, max_length=512)
    cloudflareApiToken: str | None = Field(default=None, max_length=512)
    prefix: str = Field(default="", max_length=256)
    quotaBytes: int | None = Field(default=None, ge=0)
    isDefault: bool = False
    createdById: str | None = None


class GDriveStorageCreateRequest(BaseModel):
    provider: Literal["gdrive"] = "gdrive"
    name: str = Field(min_length=1, max_length=120)
    authMode: Literal["oauth", "service_account"] = "oauth"
    clientId: str | None = Field(default=None, max_length=512)
    clientSecret: str | None = Field(default=None, max_length=512)
    refreshToken: str | None = Field(default=None, max_length=2048)
    serviceAccountJson: str | None = Field(default=None, max_length=32768)
    folderId: str | None = Field(default=None, max_length=256)
    folderName: str = Field(default="Relay Storage", max_length=120)
    createFolderIfMissing: bool = True
    isDefault: bool = False
    createdById: str | None = None


class StorageUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    isEnabled: bool | None = None
    isDefault: bool | None = None
    quotaBytes: int | None = Field(default=None, ge=0)
    isTelegramPremium: bool | None = None


class MediaAckRequest(BaseModel):
    recipientId: str = Field(min_length=1, max_length=128)
    ciphertextSha256: str | None = Field(default=None, max_length=128)


class TelegramStartLoginRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    apiId: int = Field(gt=0)
    apiHash: str = Field(min_length=16, max_length=128)
    phone: str = Field(min_length=6, max_length=32)
    isDefault: bool = False
    createdById: str | None = None


class TelegramVerifyCodeRequest(BaseModel):
    code: str = Field(min_length=3, max_length=16)


class TelegramVerifyPasswordRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class TelegramCreateChannelRequest(BaseModel):
    title: str = Field(min_length=1, max_length=128)
    about: str = Field(default="Relay Server persistent media & chat storage", max_length=255)
    setAsTarget: bool = True


class TelegramSelectTargetRequest(BaseModel):
    peerId: int
    title: str = Field(min_length=1, max_length=128)
    kind: Literal["saved", "channel", "group"] = "channel"
    username: str | None = None
    accessHash: str | None = None


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return val.replace(tzinfo=UTC).isoformat()
        return val.isoformat()
    return str(val)


def serialize_storage_row(row: dict[str, Any]) -> dict[str, Any]:
    raw_meta = row.get("publicMeta")
    public_meta: dict[str, Any] = {}
    if isinstance(raw_meta, str) and raw_meta.strip():
        try:
            parsed = json.loads(raw_meta)
            if isinstance(parsed, dict):
                public_meta = parsed
        except Exception:
            public_meta = {}
    elif isinstance(raw_meta, dict):
        public_meta = raw_meta

    used = row.get("usedBytes")
    total = row.get("totalBytes")

    return {
        "id": row["id"],
        "name": row["name"],
        "provider": row["provider"],
        "isEnabled": bool(row.get("isEnabled", True)),
        "isDefault": bool(row.get("isDefault", False)),
        "status": row.get("status", "pending"),
        "lastError": row.get("lastError"),
        "publicMeta": public_meta,
        "usedBytes": str(int(used)) if used is not None else None,
        "totalBytes": str(int(total)) if total is not None else None,
        "objectCount": int(row["objectCount"]) if row.get("objectCount") is not None else None,
        "lastLatencyMs": (
            int(row["lastLatencyMs"]) if row.get("lastLatencyMs") is not None else None
        ),
        "avgThroughputBps": (
            str(int(row["avgThroughputBps"]))
            if row.get("avgThroughputBps") is not None
            else None
        ),
        "successCount": int(row.get("successCount") or 0),
        "failureCount": int(row.get("failureCount") or 0),
        "consecutiveFailures": int(row.get("consecutiveFailures") or 0),
        "circuitOpenUntil": _iso(row.get("circuitOpenUntil")),
        "isTelegramPremium": bool(row.get("isTelegramPremium", False)),
        "lastCheckedAt": _iso(row.get("lastCheckedAt")),
        "createdById": row.get("createdById"),
        "createdAt": _iso(row.get("createdAt")),
        "updatedAt": _iso(row.get("updatedAt")),
    }

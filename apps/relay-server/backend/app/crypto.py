import base64
import hashlib
import json
import logging
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import get_settings

logger = logging.getLogger("relay.crypto")

_fallback_warned = False


def _derive_fernet_key(secret: str, info: bytes) -> bytes:
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"relay-server-storage-v1",
        info=info,
    )
    return base64.urlsafe_b64encode(hkdf.derive(secret.encode("utf-8")))


def _get_fernet() -> Fernet:
    global _fallback_warned
    settings = get_settings()

    raw_key = settings.storage_encryption_key.strip()
    if raw_key:
        try:
            return Fernet(raw_key.encode("utf-8"))
        except Exception:
            # Allow hex or passphrase strings by deriving a valid 32-byte Fernet key.
            digest = hashlib.sha256(raw_key.encode("utf-8")).digest()
            return Fernet(base64.urlsafe_b64encode(digest))

    fallback_secret = settings.better_auth_secret.strip() or settings.ops_api_token.strip()
    if not fallback_secret:
        raise RuntimeError(
            "STORAGE_ENCRYPTION_KEY is not configured and no fallback secret is available."
        )

    if not _fallback_warned:
        logger.warning(
            "STORAGE_ENCRYPTION_KEY is unset; deriving storage encryption key from server secret."
        )
        _fallback_warned = True

    return Fernet(_derive_fernet_key(fallback_secret, b"storage-provider-credentials"))


def encrypt_json(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return _get_fernet().encrypt(raw).decode("utf-8")


def decrypt_json(token: str) -> dict[str, Any]:
    if not token:
        return {}
    try:
        decrypted = _get_fernet().decrypt(token.encode("utf-8"))
        data = json.loads(decrypted.decode("utf-8"))
        return data if isinstance(data, dict) else {}
    except InvalidToken as exc:
        raise ValueError(
            "Unable to decrypt stored credentials. Verify STORAGE_ENCRYPTION_KEY has not changed."
        ) from exc


def mask_phone(phone: str | None) -> str | None:
    if not phone:
        return None
    cleaned = phone.strip()
    if len(cleaned) <= 5:
        return "*" * len(cleaned)
    return f"{cleaned[:3]}{'*' * max(3, len(cleaned) - 5)}{cleaned[-2:]}"


def mask_identifier(value: str | None, keep_start: int = 4, keep_end: int = 4) -> str | None:
    if not value:
        return None
    cleaned = value.strip()
    if len(cleaned) <= keep_start + keep_end:
        return f"{cleaned[:2]}***"
    return f"{cleaned[:keep_start]}…{cleaned[-keep_end:]}"

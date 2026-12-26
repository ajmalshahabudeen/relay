from functools import lru_cache
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic_settings import BaseSettings, SettingsConfigDict


def normalize_postgres_url(url: str) -> str:
    """Strip Prisma-only query parameters (such as `schema`) for libpq/psycopg."""
    raw = url.strip()
    if not raw:
        return raw
    parts = urlsplit(raw)
    if parts.scheme not in {"postgres", "postgresql"}:
        return raw
    filtered_query = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() != "schema"
    ]
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(filtered_query), parts.fragment)
    )


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Relay Server API"
    app_version: str = "0.1.0"
    environment: str = "production"
    log_level: str = "INFO"

    api_host: str = "0.0.0.0"
    api_port: int = 38491

    database_url: str = "postgresql://relay:relay@postgres:5432/relay"
    redis_url: str = "redis://redis:6379/0"

    allowed_origins: str = "http://localhost:38490,http://127.0.0.1:38490"
    dramatiq_job_ttl_seconds: int = 3600

    # Protected /ops/* and /internal/* API token (fail-closed when empty)
    ops_api_token: str = ""
    # Dedicated Fernet encryption key for persisted storage provider credentials.
    # Falls back to HKDF-derived key from BETTER_AUTH_SECRET if unset.
    storage_encryption_key: str = ""
    better_auth_secret: str = ""

    # WebSocket & realtime pub/sub settings
    ws_ticket_ttl_seconds: int = 60
    ws_heartbeat_interval_seconds: int = 15
    realtime_channel: str = "relay:realtime"
    pg_notify_channel: str = "relay_events"

    # Temporary Docker staging spool & intelligent storage retention settings
    spool_dir: str = "/spool"
    spool_max_file_bytes: int = 2 * 1024 * 1024 * 1024  # 2 GiB default safety cap per encrypted blob
    spool_orphan_max_age_seconds: int = 7200  # 2 hours
    failed_spool_retention_seconds: int = 86400  # 24 hours before failed spool blobs can be reaped
    media_ticket_ttl_seconds: int = 300
    media_chunk_size_bytes: int = 1 * 1024 * 1024  # 1 MiB default chunk size
    media_max_chunks: int = 4096
    media_upload_ttl_hours: int = 24
    media_per_user_quota_bytes: int = 5 * 1024 * 1024 * 1024  # 5 GiB active per-user quota
    # Persistent Docker storage directory for user profile photos
    avatars_dir: str = "/avatars"
    avatar_max_bytes: int = 8 * 1024 * 1024  # 8 MiB safety cap per profile photo
    file_inactivity_days: int = 60
    cleanup_interval_seconds: int = 900  # 15 minutes
    storage_upload_max_retries: int = 3
    storage_circuit_failure_threshold: int = 3
    storage_circuit_cooldown_seconds: int = 300
    storage_parallel_workers: int = 4

    # Calls & TURN relay (RFC 8489 / coturn TURN REST HMAC-SHA1 ephemeral credentials)
    turn_secret: str = ""
    turn_realm: str = "relay.local"
    turn_urls: str = ""
    turn_ttl_seconds: int = 3600
    call_ring_timeout_seconds: int = 45
    call_signal_ttl_seconds: int = 120

    # Push notifications (self-hosted Relay WS + optional UnifiedPush/ntfy work with ZERO Firebase;
    # optional FCM HTTP v1 / APNs / Expo Push drivers activate only when credentials are provided)
    push_enabled: bool = True
    push_allow_private_http: bool = False
    push_default_ntfy_url: str = ""
    push_default_ntfy_token: str = ""
    push_http_timeout_seconds: float = 8.0
    fcm_project_id: str = ""
    fcm_service_account_json: str = ""
    apns_key_id: str = ""
    apns_team_id: str = ""
    apns_bundle_id: str = "app.relay.messenger"
    apns_private_key: str = ""
    apns_use_sandbox: bool = False
    expo_push_access_token: str = ""

    # Health monitor, automated backup, and self-healing recovery settings
    backup_dir: str = "/backups"
    backup_interval_seconds: int = 1800
    backup_retention_count: int = 10
    health_check_interval_seconds: int = 30
    deep_check_interval_seconds: int = 300
    db_failure_threshold: int = 3
    redis_failure_threshold: int = 3
    auto_repair_enabled: bool = True
    auto_restore_enabled: bool = True
    auto_repair_cooldown_seconds: int = 300
    max_repairs_per_hour: int = 3
    required_db_tables: str = (
        "user,session,account,verification,passkey,organization,member,invitation,twoFactor,"
        "storageProvider,relayFile,relayFileChunk,relayFileRecipient,pushDevice,device,"
        "outboxJob,pollVote,callSignalQueue,statusView,userReport"
    )

    @property
    def psycopg_database_url(self) -> str:
        return normalize_postgres_url(self.database_url)

    @property
    def cors_origins(self) -> list[str]:
        return [
            origin.strip()
            for origin in self.allowed_origins.split(",")
            if origin.strip()
        ]

    @property
    def required_tables(self) -> list[str]:
        return [
            name.strip()
            for name in self.required_db_tables.split(",")
            if name.strip()
        ]

    @property
    def turn_url_list(self) -> list[str]:
        return [
            entry.strip()
            for entry in self.turn_urls.split(",")
            if entry.strip()
        ]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

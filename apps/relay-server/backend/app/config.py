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


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

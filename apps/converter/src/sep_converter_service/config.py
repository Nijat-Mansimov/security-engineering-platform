from functools import lru_cache
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment configuration (prefix ``CONVERTER_``). Validated at startup."""

    model_config = SettingsConfigDict(env_prefix="CONVERTER_", extra="ignore", frozen=True)

    environment: Literal["development", "test", "production"] = "development"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    docs_enabled: bool = False
    # Queries are untrusted input; bound request size from day one.
    max_request_bytes: int = Field(default=1_048_576, ge=1024, le=10 * 1_048_576)

    # HMAC shared secret for API/worker -> converter requests (ADR-0014).
    service_secret: SecretStr = Field(min_length=32)
    #: Accepted clock skew / replay window for signed requests.
    signature_max_age_seconds: int = Field(default=300, ge=30, le=900)

    # AI fallback (disabled unless configured).
    ai_provider: Literal["none", "anthropic"] = "none"
    ai_model: str = Field(default="claude-opus-5-5", pattern=r"^[a-z0-9][a-z0-9.\-]{1,63}$")
    ai_api_key: SecretStr | None = None
    ai_effort: Literal["low", "medium", "high"] = "medium"
    ai_timeout_seconds: float = Field(default=60.0, ge=5, le=300)
    ai_max_output_tokens: int = Field(default=16_000, ge=1_024, le=32_000)

    # Observability (ADR-0020): all optional.
    otlp_endpoint: str | None = Field(default=None, pattern=r"^https?://[^\s]{1,500}$")
    metrics_port: int = Field(default=0, ge=0, le=65535)
    sentry_dsn: SecretStr | None = None

    @field_validator("otlp_endpoint", "sentry_dsn", mode="before")
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        return None if value == "" else value

    @model_validator(mode="after")
    def _check_ai(self) -> Self:
        if self.ai_provider != "none" and (
            self.ai_api_key is None or not self.ai_api_key.get_secret_value()
        ):
            raise ValueError("CONVERTER_AI_API_KEY is required when CONVERTER_AI_PROVIDER is set")
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()  # values come from the environment (CONVERTER_*)

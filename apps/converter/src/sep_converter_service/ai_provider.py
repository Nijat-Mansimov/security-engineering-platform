"""AI fallback adapters for the engine's provider-independent ``AiProvider``.

Only the Anthropic adapter exists today; it is used when
``CONVERTER_AI_PROVIDER=anthropic``. Query content never reaches the logs.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import anthropic

from sep_converter.ai import AiRequest, AiResponse, AiUnavailableError
from sep_converter_service.config import Settings

logger = logging.getLogger("sep_converter_service.ai")

#: Server-side refusal fallback (route a declined request to a fallback model).
FALLBACK_BETA = "server-side-fallback-2026-07-01"


class AnthropicProvider:
    def __init__(self, settings: Settings, client: Any | None = None) -> None:
        if settings.ai_api_key is None:
            raise ValueError("AI API key missing")
        self._model = settings.ai_model
        self._effort = settings.ai_effort
        self._max_tokens = settings.ai_max_output_tokens
        self._client = client or anthropic.Anthropic(
            api_key=settings.ai_api_key.get_secret_value(),
            timeout=settings.ai_timeout_seconds,
            max_retries=1,
        )

    @property
    def name(self) -> str:
        return "anthropic"

    @property
    def model(self) -> str:
        return self._model

    def complete(self, request: AiRequest) -> AiResponse:
        try:
            response = self._client.beta.messages.create(
                model=self._model,
                max_tokens=self._max_tokens,
                betas=[FALLBACK_BETA],
                fallbacks="default",
                system=request.system,
                messages=[{"role": "user", "content": request.user}],
                output_config={
                    "effort": self._effort,
                    "format": {"type": "json_schema", "schema": request.output_schema},
                },
            )
        except anthropic.RateLimitError as exc:
            logger.warning("ai provider rate limited (status %s)", exc.status_code)
            raise AiUnavailableError("rate limited") from exc
        except anthropic.APIStatusError as exc:
            logger.warning("ai provider error (status %s)", exc.status_code)
            raise AiUnavailableError("provider error") from exc
        except anthropic.APIConnectionError as exc:
            logger.warning("ai provider unreachable")
            raise AiUnavailableError("provider unreachable") from exc

        if response.stop_reason == "refusal":
            logger.info("ai provider declined the request")
            raise AiUnavailableError("declined")
        if response.stop_reason == "max_tokens":
            raise AiUnavailableError("output truncated")
        text = "".join(
            str(getattr(block, "text", ""))
            for block in response.content
            if getattr(block, "type", None) == "text"
        )
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise AiUnavailableError("invalid JSON") from exc
        if not isinstance(data, dict):
            raise AiUnavailableError("invalid JSON")
        query = data.get("query")
        notes = data.get("notes", [])
        if not isinstance(query, str) or not isinstance(notes, list):
            raise AiUnavailableError("unexpected output shape")
        if len(query) > request.max_output_chars:
            raise AiUnavailableError("output too long")
        return AiResponse(query, tuple(str(n) for n in notes if isinstance(n, str)))


def build_ai_provider(settings: Settings) -> AnthropicProvider | None:
    if settings.ai_provider == "anthropic":
        return AnthropicProvider(settings)
    return None

"""Resource limits for untrusted queries (checked while lexing/parsing)."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Limits:
    max_query_chars: int = 65_536
    max_tokens: int = 20_000
    max_depth: int = 64
    max_stages: int = 200
    max_list_items: int = 1_000
    max_string_chars: int = 8_192


DEFAULT_LIMITS = Limits()

"""Dialect identity.

Every query dialect is identified by platform, language and an optional
platform version (e.g. ``splunk:spl``, ``microsoft-sentinel:kql``,
``cortex-xsiam:xql@3.x``). The canonical string form is used in APIs,
golden-test directories and field-mapping files.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_SEGMENT = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_VERSION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")


@dataclass(frozen=True, slots=True)
class DialectId:
    platform: str
    language: str
    version: str | None = None

    def __post_init__(self) -> None:
        if not _SEGMENT.fullmatch(self.platform):
            raise ValueError("invalid dialect platform identifier")
        if not _SEGMENT.fullmatch(self.language):
            raise ValueError("invalid dialect language identifier")
        if self.version is not None and not _VERSION.fullmatch(self.version):
            raise ValueError("invalid dialect version identifier")

    @property
    def key(self) -> str:
        base = f"{self.platform}:{self.language}"
        return f"{base}@{self.version}" if self.version else base

    @classmethod
    def parse(cls, value: str) -> DialectId:
        if len(value) > 200:
            raise ValueError("dialect identifier too long")
        base, sep, version = value.partition("@")
        platform, colon, language = base.partition(":")
        if not colon:
            raise ValueError("dialect identifier must be '<platform>:<language>[@<version>]'")
        if sep and not version:
            raise ValueError("dialect version must not be empty")
        return cls(platform=platform, language=language, version=version or None)

    def __str__(self) -> str:
        return self.key

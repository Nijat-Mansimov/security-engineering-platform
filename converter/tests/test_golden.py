"""Golden conversion tests.

Each directory in ``tests/golden`` holds ``case.json`` and ``source.<ext>``.
``case.json`` lists the expected outcome per target and mode; when a query is
expected, it is stored in ``<target-language>.<mode>.txt`` next to it and
compared byte for byte.

Regenerate expected files (then review the diff!) with:
    SEP_GOLDEN_UPDATE=1 pytest converter/tests/test_golden.py
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest

from sep_converter.engine import ConversionEngine, ConversionRequest, Mode
from sep_converter.registry import ParseOptions

GOLDEN = Path(__file__).parent / "golden"
UPDATE = os.environ.get("SEP_GOLDEN_UPDATE") == "1"
ENGINE = ConversionEngine()


def _cases() -> list[tuple[str, str, str, dict[str, Any]]]:
    out: list[tuple[str, str, str, dict[str, Any]]] = []
    for case_dir in sorted(p for p in GOLDEN.iterdir() if p.is_dir()):
        spec = json.loads((case_dir / "case.json").read_text("utf-8"))
        for target, modes in spec["expect"].items():
            for mode, expectation in modes.items():
                out.append((case_dir.name, target, mode, expectation))
    return out


def _source(case_dir: Path) -> str:
    files = [p for p in case_dir.iterdir() if p.name.startswith("source.")]
    assert len(files) == 1, case_dir
    return files[0].read_text("utf-8").rstrip("\n")


@pytest.mark.parametrize(
    ("case", "target", "mode", "expectation"),
    _cases(),
    ids=lambda v: v if isinstance(v, str) else "",
)
def test_golden(case: str, target: str, mode: str, expectation: dict[str, Any]) -> None:
    case_dir = GOLDEN / case
    spec = json.loads((case_dir / "case.json").read_text("utf-8"))
    options = ParseOptions(xql_case_sensitive=spec.get("options", {}).get("xqlCaseSensitive"))
    result = ENGINE.convert(
        ConversionRequest(spec["source"], target, _source(case_dir), Mode(mode), options)
    )
    language = target.split(":")[1]
    expected_file = case_dir / f"{language}.{mode}.txt"

    assert result.status.value == expectation["status"], (result.error, result.warnings)
    if "error" in expectation:
        assert result.error is not None and result.error.code == expectation["error"]
    if "roundtrip" in expectation:
        assert result.validation.roundtrip_equivalent is expectation["roundtrip"]
    if "reviewRequired" in expectation:
        assert result.review_required is expectation["reviewRequired"]
    codes = (
        {d.code for d in result.warnings}
        | {d.code for d in result.semantic_differences}
        | {d.code for d in result.unsupported}
    )
    for code in expectation.get("codes", []):
        assert code in codes, (code, sorted(codes))
    if result.query is None:
        assert not expected_file.exists() or UPDATE
        return
    assert result.validation.syntax_valid is True
    if UPDATE:
        expected_file.write_text(result.query + "\n", "utf-8")
    assert expected_file.exists(), f"missing golden file {expected_file.name}"
    assert result.query == expected_file.read_text("utf-8").rstrip("\n")


def test_every_case_covers_both_other_dialects() -> None:
    dialects = {"splunk:spl", "microsoft-sentinel:kql", "cortex-xsiam:xql"}
    for case_dir in GOLDEN.iterdir():
        if not case_dir.is_dir():
            continue
        spec = json.loads((case_dir / "case.json").read_text("utf-8"))
        assert set(spec["expect"]) == dialects - {spec["source"]}, case_dir.name

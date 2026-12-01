import pytest

from sep_converter import __version__
from sep_converter.core import DialectId


def test_version_is_exposed() -> None:
    assert __version__ == "0.2.0"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("splunk:spl", DialectId("splunk", "spl")),
        ("microsoft-sentinel:kql", DialectId("microsoft-sentinel", "kql")),
        ("cortex-xsiam:xql@3.x", DialectId("cortex-xsiam", "xql", "3.x")),
    ],
)
def test_parse_round_trip(raw: str, expected: DialectId) -> None:
    parsed = DialectId.parse(raw)
    assert parsed == expected
    assert str(parsed) == raw


@pytest.mark.parametrize(
    "raw",
    ["", "splunk", "Splunk:spl", "splunk:", ":spl", "splunk:spl@", "a:b@bad version", "x" * 201],
)
def test_parse_rejects_invalid(raw: str) -> None:
    with pytest.raises(ValueError):
        DialectId.parse(raw)


def test_dialect_is_immutable() -> None:
    dialect = DialectId("splunk", "spl")
    with pytest.raises(AttributeError):
        dialect.platform = "other"  # type: ignore[misc]

"""Security Engineering Platform query conversion engine.

Pipeline: parse (per-dialect AST) -> lower (IR) -> normalise -> map fields ->
generate -> validate. See docs/converter/README.md and ADR-0014.
"""

__version__ = "0.2.0"

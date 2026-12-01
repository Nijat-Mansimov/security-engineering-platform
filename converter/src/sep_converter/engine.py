"""Conversion pipeline.

input validation -> dialect resolution -> parse (AST) -> lower (IR) ->
normalise -> semantic checks -> source/field mapping -> deterministic
generation -> target re-parse + round-trip comparison -> result. AI is only
used in Assisted/Best-effort mode when the deterministic path hits an
unsupported construct.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum

from sep_converter import __version__
from sep_converter.ai import AiProvider, AiTask, AiUnavailableError, build_request, clean_response
from sep_converter.core import ir
from sep_converter.core.diagnostics import Diagnostic, DiagnosticBag, QueryError, Severity
from sep_converter.generators.base import GenContext
from sep_converter.mappings import MappingError, MappingOverrides, Profile, load_profile
from sep_converter.registry import DEFAULT_REGISTRY, DialectEntry, ParseOptions, ParserRegistry
from sep_converter.translators import normalize
from sep_converter.translators.mapping import (
    PASSTHROUGH_SOURCE,
    FieldMappingEntry,
    MappingState,
    SemanticDifference,
    resolve_source,
    to_canonical,
    to_target,
)


class Mode(StrEnum):
    STRICT = "strict"
    ASSISTED = "assisted"
    BEST_EFFORT = "best_effort"


class Status(StrEnum):
    SUCCEEDED = "succeeded"
    SUCCEEDED_WITH_WARNINGS = "succeeded_with_warnings"
    FAILED = "failed"


class Method(StrEnum):
    DETERMINISTIC = "deterministic"
    AI_ASSISTED = "ai_assisted"
    NONE = "none"


@dataclass(frozen=True, slots=True)
class ConversionRequest:
    source: str
    target: str
    query: str
    mode: Mode = Mode.STRICT
    options: ParseOptions = field(default_factory=ParseOptions)
    profile: str = "default"
    overrides: MappingOverrides | None = None


@dataclass(slots=True)
class Validation:
    syntax_valid: bool | None = None
    roundtrip_equivalent: bool | None = None
    diagnostics: list[Diagnostic] = field(default_factory=list)

    def to_dict(self) -> dict[str, object]:
        return {
            "targetSyntaxValid": self.syntax_valid,
            "roundTripEquivalent": self.roundtrip_equivalent,
            "diagnostics": [d.to_dict() for d in self.diagnostics],
        }


@dataclass(slots=True)
class ConversionResult:
    source_dialect: str
    target_dialect: str
    mode: Mode
    status: Status = Status.FAILED
    method: Method = Method.NONE
    query: str | None = None
    warnings: list[Diagnostic] = field(default_factory=list)
    unsupported: list[Diagnostic] = field(default_factory=list)
    field_mappings: list[FieldMappingEntry] = field(default_factory=list)
    semantic_differences: list[SemanticDifference] = field(default_factory=list)
    validation: Validation = field(default_factory=Validation)
    review_required: bool = True
    error: Diagnostic | None = None
    logical_source: str | None = None
    ai: dict[str, str] | None = None
    profile: str = "default"
    profile_version: str = ""

    def to_dict(self) -> dict[str, object]:
        return {
            "sourceDialect": self.source_dialect,
            "targetDialect": self.target_dialect,
            "mode": self.mode.value,
            "status": self.status.value,
            "method": self.method.value,
            "query": self.query,
            "warnings": [d.to_dict() for d in self.warnings],
            "unsupported": [d.to_dict() for d in self.unsupported],
            "fieldMappings": [e.to_dict() for e in self.field_mappings],
            "semanticDifferences": [d.to_dict() for d in self.semantic_differences],
            "validation": self.validation.to_dict(),
            "reviewRequired": self.review_required,
            "error": self.error.to_dict() if self.error else None,
            "logicalSource": self.logical_source,
            "ai": self.ai,
            "profile": {"name": self.profile, "version": self.profile_version},
            "engineVersion": __version__,
        }


@dataclass(slots=True)
class ValidationOutcome:
    dialect: str
    valid: bool
    diagnostics: list[Diagnostic]

    def to_dict(self) -> dict[str, object]:
        return {
            "dialect": self.dialect,
            "valid": self.valid,
            "diagnostics": [d.to_dict() for d in self.diagnostics],
        }


class _AbortError(Exception):
    def __init__(self, diagnostic: Diagnostic, *, ai_eligible: bool = False) -> None:
        super().__init__(diagnostic.message)
        self.diagnostic = diagnostic
        self.ai_eligible = ai_eligible


def _err(code: str, message: str) -> Diagnostic:
    return Diagnostic(code, Severity.ERROR, message)


class ConversionEngine:
    def __init__(
        self, registry: ParserRegistry = DEFAULT_REGISTRY, ai: AiProvider | None = None
    ) -> None:
        self.registry = registry
        self.ai = ai

    # ------------------------------------------------------------ validation

    def validate(
        self, dialect: str, query: str, options: ParseOptions | None = None
    ) -> ValidationOutcome:
        """Syntax + subset + semantic check of one query (no conversion)."""
        options = options or ParseOptions()
        entry = self.registry.resolve(dialect)
        bag = DiagnosticBag()
        try:
            entry.to_ir(query, bag, options)
        except QueryError as exc:
            return ValidationOutcome(entry.key, False, [exc.diagnostic, *bag.items])
        return ValidationOutcome(entry.key, True, list(bag.items))

    def identify(self, query: str) -> list[str]:
        """Dialects whose parser accepts the query (pipeline step 'source identification')."""
        out: list[str] = []
        for entry in self.registry.entries():
            try:
                entry.to_ir(query, DiagnosticBag(), ParseOptions(xql_case_sensitive=False))
            except QueryError:
                continue
            out.append(entry.key)
        return out

    # ------------------------------------------------------------ conversion

    def convert(self, req: ConversionRequest) -> ConversionResult:
        result = ConversionResult(req.source, req.target, req.mode, profile=req.profile)
        try:
            source = self.registry.resolve(req.source)
            target = self.registry.resolve(req.target)
        except QueryError as exc:
            result.error = exc.diagnostic
            return result
        result.source_dialect, result.target_dialect = source.key, target.key
        if source.key == target.key:
            result.error = _err("dialect.same", "Source and target dialect are the same")
            return result
        try:
            profile = load_profile(req.profile, req.overrides)
        except MappingError as exc:
            result.error = _err("mapping.invalid", f"Invalid field mapping: {exc}")
            return result
        result.profile_version = profile.version
        try:
            self._deterministic(req, source, target, profile, result)
        except _AbortError as abort:
            result.query = None
            result.status = Status.FAILED
            result.method = Method.NONE
            if abort.diagnostic.code.startswith("unsupported."):
                result.unsupported.append(abort.diagnostic)
            result.error = abort.diagnostic
            if abort.ai_eligible and req.mode is not Mode.STRICT and self.ai is not None:
                self._ai_fallback(req, source, target, profile, result)
        self._finish(result)
        return result

    def _deterministic(
        self,
        req: ConversionRequest,
        source: DialectEntry,
        target: DialectEntry,
        profile: Profile,
        result: ConversionResult,
    ) -> None:
        bag = DiagnosticBag()
        try:
            src_ir = source.to_ir(req.query, bag, req.options)
        except QueryError as exc:
            raise _AbortError(
                exc.diagnostic, ai_eligible=exc.code.startswith("unsupported.")
            ) from exc
        result.warnings.extend(d for d in bag.items if d.severity is not Severity.ERROR)
        if req.mode is Mode.STRICT and any(
            d.code == "xql.case_sensitivity_assumed" for d in bag.items
        ):
            raise _AbortError(
                _err(
                    "strict.case_sensitivity_unknown",
                    (
                        "Strict mode needs to know how the XQL query compares "
                        "strings: add 'config case_sensitive' or pass the "
                        "xqlCaseSensitive option"
                    ),
                )
            )

        state = MappingState()
        try:
            canonical = to_canonical(
                normalize.query(src_ir),
                profile,
                source.key,
                state,
                passthrough=req.mode is not Mode.STRICT,
            )
        except QueryError as exc:
            raise _AbortError(exc.diagnostic) from exc
        result.logical_source = state.logical_source
        canonical = normalize.query(canonical)

        if state.unmapped_source and req.mode is Mode.STRICT:
            raise _AbortError(
                _err(
                    "strict.field_unmapped",
                    (
                        f"No mapping for field(s) {_names(state.unmapped_source)} in the "
                        f"'{state.logical_source}' source of the mapping profile. Strict mode "
                        "only uses exactly mapped fields: add them to a field mapping set, "
                        "or use assisted mode to keep their names"
                    ),
                )
            )
        try:
            target_ir, mapping = to_target(
                canonical,
                profile,
                target.key,
                state,
                ident=target.identifier,
                passthrough=req.mode is not Mode.STRICT,
            )
        except QueryError as exc:
            raise _AbortError(exc.diagnostic) from exc
        if state.unmapped_target and req.mode is Mode.STRICT:
            raise _AbortError(
                _err(
                    "strict.field_unmapped",
                    (
                        f"Field(s) {_names(state.unmapped_target)} have no equivalent in the "
                        f"target dialect for the '{state.logical_source}' source. Add them to a "
                        "field mapping set, or use assisted mode to keep their names"
                    ),
                )
            )
        lossy = [d for d in state.differences if d.severity == "lossy"]
        if req.mode is Mode.STRICT and lossy:
            raise _AbortError(
                _err(
                    "strict.lossy_mapping",
                    (
                        "Strict mode requires exact equivalence, but: "
                        + " | ".join(d.message for d in lossy[:3])
                        + ". Use best-effort mode to accept this approximation"
                    ),
                )
            )

        ctx = GenContext(
            state, allow_lossy=req.mode is Mode.BEST_EFFORT, time_field=_time_field(mapping)
        )
        try:
            text = target.generate(target_ir, ctx)
        except QueryError as exc:
            raise _AbortError(
                exc.diagnostic, ai_eligible=exc.code.startswith("unsupported.")
            ) from exc

        result.query = text
        result.method = Method.DETERMINISTIC
        result.warnings.extend(state.warnings)
        result.field_mappings = list(state.entries.values())
        result.semantic_differences = list(state.differences)
        if state.unmapped_source or state.unmapped_target:
            count = len(state.unmapped_source) + len(state.unmapped_target)
            result.warnings.append(
                Diagnostic(
                    "mapping.field_passthrough",
                    Severity.WARNING,
                    f"{count} field(s) were not mapped and are used with their original names",
                )
            )
        result.validation = self._validate_output(text, target, profile, target_ir, req)
        if result.validation.syntax_valid is False:
            raise _AbortError(
                _err(
                    "validation.target_parse_failed",
                    "The generated query does not parse with the target parser (converter defect)",
                )
            )
        if result.validation.roundtrip_equivalent is False and req.mode is Mode.STRICT:
            raise _AbortError(
                _err(
                    "strict.roundtrip_mismatch",
                    (
                        "The generated query could not be verified as equivalent; "
                        "strict mode rejects it"
                    ),
                )
            )

    def _validate_output(
        self,
        text: str,
        target: DialectEntry,
        profile: Profile,
        expected: ir.Query,
        req: ConversionRequest,
    ) -> Validation:
        validation = Validation()
        bag = DiagnosticBag()
        try:
            reparsed = target.to_ir(text, bag, ParseOptions(limits=req.options.limits))
        except QueryError as exc:
            validation.syntax_valid = False
            validation.diagnostics.append(exc.diagnostic)
            return validation
        validation.syntax_valid = True
        try:
            if expected.source.logical == PASSTHROUGH_SOURCE:
                reparsed = normalize.query(reparsed)
                reparsed = ir.Query(
                    ir.Source(reparsed.source.native, PASSTHROUGH_SOURCE),
                    reparsed.stages,
                    reparsed.time_window,
                )
            else:
                reparsed = resolve_source(
                    normalize.query(reparsed), profile, target.key, MappingState()
                )
        except QueryError as exc:
            validation.roundtrip_equivalent = False
            validation.diagnostics.append(exc.diagnostic)
            return validation
        got = normalize.fingerprint(reparsed)
        want = normalize.fingerprint(expected)
        validation.roundtrip_equivalent = got == want
        if not validation.roundtrip_equivalent:
            validation.diagnostics.append(
                Diagnostic(
                    "validation.roundtrip_mismatch",
                    Severity.WARNING,
                    (
                        "Re-parsing the generated query does not give the same logic "
                        "as the source; review the differences"
                    ),
                )
            )
        return validation

    def _ai_fallback(
        self,
        req: ConversionRequest,
        source: DialectEntry,
        target: DialectEntry,
        profile: Profile,
        result: ConversionResult,
    ) -> None:
        assert self.ai is not None
        reasons = tuple(
            d.code for d in [*(result.unsupported or []), *([result.error] if result.error else [])]
        )
        hints: dict[str, str] = {}
        for _sid, dialects in profile.sources.items():
            src_map, tgt_map = dialects.get(source.key), dialects.get(target.key)
            if src_map and tgt_map:
                for canonical, nf in src_map.fields.items():
                    if canonical in tgt_map.fields:
                        hints.setdefault(nf.name, tgt_map.fields[canonical].name)
        task = AiTask(source.key, source.name, target.key, target.name, req.query, reasons, hints)
        try:
            response = clean_response(self.ai.complete(build_request(task)))
        except AiUnavailableError:
            result.warnings.append(
                Diagnostic(
                    "ai.unavailable", Severity.WARNING, "AI-assisted conversion was not available"
                )
            )
            return
        result.ai = {"provider": self.ai.name, "model": self.ai.model}
        if not response.query:
            result.warnings.append(
                Diagnostic(
                    "ai.declined", Severity.WARNING, "The AI fallback could not translate the query"
                )
            )
            return
        bag = DiagnosticBag()
        try:
            target.to_ir(response.query, bag, ParseOptions(xql_case_sensitive=True))
        except QueryError as exc:
            result.warnings.append(
                Diagnostic(
                    "ai.output_invalid",
                    Severity.WARNING,
                    "The AI output was rejected because it does not parse with the target parser",
                )
            )
            result.validation = Validation(False, None, [exc.diagnostic])
            return
        result.query = response.query
        result.error = None
        result.method = Method.AI_ASSISTED
        result.status = Status.SUCCEEDED_WITH_WARNINGS
        result.validation = Validation(True, None, list(bag.items))
        result.warnings.append(
            Diagnostic(
                "ai.generated",
                Severity.WARNING,
                "Generated by the AI fallback: semantics are not verified by the converter",
            )
        )
        for note in response.notes:
            result.semantic_differences.append(SemanticDifference("ai.note", "lossy", note))

    @staticmethod
    def _finish(result: ConversionResult) -> None:
        if result.query is None:
            result.status = Status.FAILED
            result.review_required = True
            return
        needs_review = (
            result.method is Method.AI_ASSISTED
            or any(d.severity == "lossy" for d in result.semantic_differences)
            or any(d.severity is not Severity.INFO for d in result.warnings)
            or any(e.status in ("passthrough", "unmapped", "lossy") for e in result.field_mappings)
            or result.validation.roundtrip_equivalent is False
        )
        if result.method is Method.DETERMINISTIC:
            result.error = None
            result.unsupported = []
            result.status = Status.SUCCEEDED_WITH_WARNINGS if needs_review else Status.SUCCEEDED
        result.review_required = needs_review


def _names(names: list[str]) -> str:
    shown = ", ".join(f"'{n}'" for n in names[:8])
    return shown + (f" and {len(names) - 8} more" if len(names) > 8 else "")


def _time_field(mapping: object) -> str | None:
    fields = getattr(mapping, "fields", {})
    nf = fields.get("time")
    return nf.name if nf else None

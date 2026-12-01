"""HTTP contract, service authentication and AI adapter tests."""

from __future__ import annotations

import json
import time
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2 as httpx
import pytest
from conftest import Signer, make_settings, signed_headers
from fastapi.testclient import TestClient
from pydantic import ValidationError

from sep_converter.ai import AiRequest, AiUnavailableError
from sep_converter_service.ai_provider import FALLBACK_BETA, AnthropicProvider, build_ai_provider
from sep_converter_service.main import create_app


@pytest.fixture
def api() -> TestClient:
    return TestClient(
        create_app(make_settings(max_request_bytes=262_144)), raise_server_exceptions=False
    )


def post(api: TestClient, path: str, payload: dict[str, Any], **kw: Any) -> Any:
    body = json.dumps(payload).encode()
    return api.post(path, content=body, headers=signed_headers("POST", path, body, **kw))


# ---------------------------------------------------------------- service authentication


@pytest.mark.parametrize("path", ["/api/v1/dialects", "/api/v1/mapping-profiles", "/api/v1/info"])
def test_get_endpoints_require_signature(api: TestClient, sign: Signer, path: str) -> None:
    assert api.get(path).status_code == 401
    assert api.get(path, headers=sign("GET", path, b"")).status_code == 200


def test_unsigned_and_badly_signed_requests_are_rejected(api: TestClient) -> None:
    payload = {"dialect": "splunk:spl", "query": "x=1"}
    body = json.dumps(payload).encode()
    path = "/api/v1/validate"
    res = api.post(path, content=body, headers={"content-type": "application/json"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "UNAUTHENTICATED"
    wrong_secret = signed_headers("POST", path, body, secret="fake-" + "y" * 40)
    assert api.post(path, content=body, headers=wrong_secret).status_code == 401


def test_signature_binds_body_path_and_method(api: TestClient) -> None:
    body = json.dumps({"dialect": "splunk:spl", "query": "x=1"}).encode()
    headers = signed_headers("POST", "/api/v1/validate", body)
    tampered = json.dumps({"dialect": "splunk:spl", "query": "x=2"}).encode()
    assert api.post("/api/v1/validate", content=tampered, headers=headers).status_code == 401
    assert api.post("/api/v1/identify", content=body, headers=headers).status_code == 401
    assert api.post("/api/v1/validate", content=body, headers=headers).status_code == 200


def test_expired_or_future_timestamps_are_rejected(api: TestClient) -> None:
    payload = {"dialect": "splunk:spl", "query": "x=1"}
    assert post(api, "/api/v1/validate", payload, ts=int(time.time()) - 3600).status_code == 401
    assert post(api, "/api/v1/validate", payload, ts=int(time.time()) + 3600).status_code == 401


def test_malformed_signature_headers_are_rejected(api: TestClient) -> None:
    body = b"{}"
    for headers in (
        {"x-sep-timestamp": "abc", "x-sep-signature": "v1=00"},
        {"x-sep-timestamp": str(int(time.time())), "x-sep-signature": "v2=00"},
        {"x-sep-timestamp": str(int(time.time())), "x-sep-signature": "v1=" + "0" * 200},
    ):
        assert api.post("/api/v1/validate", content=body, headers=headers).status_code == 401


def test_health_stays_public(api: TestClient) -> None:
    assert api.get("/api/v1/health/live").status_code == 200


def test_settings_require_strong_secret_and_ai_key() -> None:
    with pytest.raises(ValidationError):
        make_settings(service_secret="short")
    with pytest.raises(ValidationError):
        make_settings(ai_provider="anthropic")
    assert build_ai_provider(make_settings()) is None


# ---------------------------------------------------------------- endpoints


def test_dialects(api: TestClient, sign: Signer) -> None:
    res = api.get("/api/v1/dialects", headers=sign("GET", "/api/v1/dialects", b""))
    ids = {d["id"] for d in res.json()["dialects"]}
    assert ids == {"cortex-xsiam:xql", "splunk:spl", "microsoft-sentinel:kql"}
    assert res.json()["modes"] == ["strict", "assisted", "best_effort"]


def test_convert_contract(api: TestClient) -> None:
    res = post(
        api,
        "/api/v1/convert",
        {
            "source": "microsoft-sentinel:kql",
            "target": "splunk:spl",
            "query": 'DeviceProcessEvents | where FileName =~ "a.exe"',
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "succeeded"
    assert body["query"] == 'tag=process tag=report process_name="a.exe"'
    assert body["validation"]["targetSyntaxValid"] is True
    assert body["reviewRequired"] is False
    assert body["engineVersion"] == "0.2.0"


def test_convert_with_tenant_overrides(api: TestClient) -> None:
    res = post(
        api,
        "/api/v1/convert",
        {
            "source": "microsoft-sentinel:kql",
            "target": "splunk:spl",
            "query": 'DeviceProcessEvents | where FileName =~ "a.exe"',
            "fieldMappings": [
                {
                    "dialect": "splunk:spl",
                    "source": "edr.process",
                    "canonical": "process.name",
                    "native": "Image",
                }
            ],
            "sourceOverrides": [
                {
                    "dialect": "splunk:spl",
                    "source": "edr.process",
                    "predicates": [{"field": "index", "value": "sysmon"}],
                }
            ],
        },
    )
    assert res.json()["query"] == 'index=sysmon Image="a.exe"'


def test_convert_failure_is_a_result_not_an_http_error(api: TestClient) -> None:
    res = post(
        api,
        "/api/v1/convert",
        {"source": "splunk:spl", "target": "microsoft-sentinel:kql", "query": "mimikatz"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "failed" and body["query"] is None
    assert body["unsupported"][0]["code"] == "unsupported.spl.free_text"
    assert body["unsupported"][0]["span"] == {"start": 0, "end": 8}


def test_request_validation_rejects_unknown_fields_and_bad_modes(api: TestClient) -> None:
    base = {"source": "splunk:spl", "target": "microsoft-sentinel:kql", "query": "x=1"}
    assert post(api, "/api/v1/convert", {**base, "mode": "yolo"}).status_code == 400
    assert post(api, "/api/v1/convert", {**base, "extra": 1}).status_code == 400
    bad_field = {
        **base,
        "fieldMappings": [
            {
                "dialect": "splunk:spl",
                "source": "edr.process",
                "canonical": "process.name",
                "native": "a b",
            }
        ],
    }
    assert post(api, "/api/v1/convert", bad_field).status_code == 400
    assert post(api, "/api/v1/convert", {**base, "query": ""}).status_code == 400


def test_invalid_mapping_override_is_reported(api: TestClient) -> None:
    res = post(
        api,
        "/api/v1/convert",
        {
            "source": "splunk:spl",
            "target": "microsoft-sentinel:kql",
            "query": "tag=process tag=report x=1",
            "fieldMappings": [
                {
                    "dialect": "splunk:spl",
                    "source": "edr.process",
                    "canonical": "no.such",
                    "native": "x",
                }
            ],
        },
    )
    assert res.json()["error"]["code"] == "mapping.invalid"


def test_validate_and_batch(api: TestClient) -> None:
    ok = post(api, "/api/v1/validate", {"dialect": "microsoft-sentinel:kql", "query": "T | take 1"})
    assert ok.json() == {"dialect": "microsoft-sentinel:kql", "valid": True, "diagnostics": []}
    unknown = post(api, "/api/v1/validate", {"dialect": "ibm-qradar:aql", "query": "SELECT 1"})
    assert unknown.status_code == 400 and unknown.json()["error"]["code"] == "UNSUPPORTED_DIALECT"
    batch = post(
        api,
        "/api/v1/validate/batch",
        {
            "items": [
                {"id": "a", "dialect": "splunk:spl", "query": "x=1 | stats count"},
                {"id": "b", "dialect": "splunk:spl", "query": "x=1 | transaction y"},
                {"id": "c", "dialect": "ibm-qradar:aql", "query": "SELECT 1"},
            ]
        },
    ).json()["results"]
    assert [(r["id"], r["valid"]) for r in batch] == [("a", True), ("b", False), ("c", False)]
    assert batch[1]["diagnostics"][0]["code"] == "unsupported.spl.command"
    assert batch[2]["diagnostics"][0]["code"] == "dialect.unsupported"


def test_batch_size_is_bounded(api: TestClient) -> None:
    items = [{"id": str(i), "dialect": "splunk:spl", "query": "x=1"} for i in range(501)]
    assert post(api, "/api/v1/validate/batch", {"items": items}).status_code in (400, 413)


def test_identify(api: TestClient) -> None:
    res = post(api, "/api/v1/identify", {"query": "DeviceProcessEvents | take 5"})
    assert res.json() == {"dialects": ["microsoft-sentinel:kql"]}


def test_errors_never_echo_the_query(api: TestClient) -> None:
    query_marker = "QUERY-MARKER-" + "z" * 8
    res = post(api, "/api/v1/validate", {"dialect": "splunk:spl", "query": f'x="{query_marker}'})
    assert query_marker not in res.text


def test_mapping_profiles(api: TestClient, sign: Signer) -> None:
    res = api.get("/api/v1/mapping-profiles", headers=sign("GET", "/api/v1/mapping-profiles", b""))
    profile = res.json()["profiles"][0]
    assert profile["name"] == "default"
    assert "edr.process" in profile["sources"]
    assert profile["sources"]["edr.process"]["dialects"]["microsoft-sentinel:kql"]["container"] == {
        "kind": "table",
        "name": "DeviceProcessEvents",
    }


# ---------------------------------------------------------------- Anthropic adapter


class _FakeMessages:
    def __init__(self, response: Any = None, error: Exception | None = None) -> None:
        self.response = response
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.response


def _client(messages: _FakeMessages) -> Any:
    return SimpleNamespace(beta=SimpleNamespace(messages=messages))


def _response(text: str, stop_reason: str = "end_turn") -> Any:
    return SimpleNamespace(
        stop_reason=stop_reason,
        content=[
            SimpleNamespace(type="thinking", thinking=""),
            SimpleNamespace(type="text", text=text),
        ],
    )


AI_SETTINGS = {"ai_provider": "anthropic", "ai_api_key": "sk-test-not-a-real-key"}
REQUEST = AiRequest("system", "user", {"type": "object"})


def test_anthropic_adapter_sends_structured_request_without_tools() -> None:
    messages = _FakeMessages(_response(json.dumps({"query": "x=1", "notes": ["n"]})))
    provider = AnthropicProvider(make_settings(**AI_SETTINGS), client=_client(messages))
    result = provider.complete(REQUEST)
    assert result.query == "x=1" and result.notes == ("n",)
    call = messages.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["system"] == "system"
    assert call["messages"] == [{"role": "user", "content": "user"}]
    assert call["output_config"]["format"] == {"type": "json_schema", "schema": {"type": "object"}}
    assert call["betas"] == [FALLBACK_BETA] and call["fallbacks"] == "default"
    assert "tools" not in call


@pytest.mark.parametrize(
    "response",
    [
        _response("", stop_reason="refusal"),
        _response('{"query": "x', stop_reason="max_tokens"),
        _response("not json"),
        _response(json.dumps({"query": 1, "notes": []})),
        _response(json.dumps(["x"])),
    ],
)
def test_anthropic_adapter_rejects_unusable_answers(response: Any) -> None:
    provider = AnthropicProvider(
        make_settings(**AI_SETTINGS), client=_client(_FakeMessages(response))
    )
    with pytest.raises(AiUnavailableError):
        provider.complete(REQUEST)


def test_anthropic_adapter_maps_api_errors() -> None:
    req = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    errors: list[Exception] = [
        anthropic.APIConnectionError(request=req),
        anthropic.RateLimitError("limited", response=httpx.Response(429, request=req), body=None),
        anthropic.InternalServerError("boom", response=httpx.Response(500, request=req), body=None),
    ]
    for error in errors:
        provider = AnthropicProvider(
            make_settings(**AI_SETTINGS), client=_client(_FakeMessages(error=error))
        )
        with pytest.raises(AiUnavailableError):
            provider.complete(REQUEST)


def test_ai_key_is_never_part_of_settings_repr() -> None:
    settings = make_settings(**AI_SETTINGS)
    assert "sk-test-not-a-real-key" not in repr(settings)
    assert "x" * 40 not in repr(settings)

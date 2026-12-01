# Query Converter service

FastAPI service exposing the `sep-converter-engine` (`/converter`). Phase 0
provides health, info, request-id propagation, body size limits and the
standard error envelope. Conversion endpoints arrive in Phase 4.

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -e './converter[dev]' -e './apps/converter[dev]'
pytest converter apps/converter
uvicorn --factory sep_converter_service.main:create_app --reload --port 8000
```

Configuration (`CONVERTER_` prefix): `ENVIRONMENT`, `LOG_LEVEL`, `DOCS_ENABLED`,
`MAX_REQUEST_BYTES`.

# @sep/api-contracts

Service-to-service contracts shared by the Core API and the worker.

- `converter.ts` — Query Converter request/response schemas (zod, mirrors
  `apps/converter/src/sep_converter_service/api/conversion.py`) and
  `ConverterClient`, which signs every request with HMAC-SHA256
  (`X-SEP-Timestamp`, `X-SEP-Signature`; ADR-0014).

Responses are validated with zod before use, so a converter that returns an
unexpected shape fails closed (`ConverterProtocolError`). Errors never contain
the query or the shared secret.

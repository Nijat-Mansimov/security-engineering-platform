# Security tests

| What                           | How                                                                                                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-sweep.test.mjs`           | OpenAPI-driven: every non-public operation rejects anonymous callers; every tenant operation rejects a foreign user token and a foreign service-account API key (403/404, no id leakage); security headers. Part of `make smoke`. Needs `SWAGGER_ENABLED=true`. |
| `zap-summary.py` + `make dast` | OWASP ZAP API scan of the running API (reports in `reports/`, git-ignored); fails on High.                                                                                                                                                                      |
| `make dr-drill`                | Backup → destroy → restore → compare (report `reports/dr-drill.json`).                                                                                                                                                                                          |
| `make scan` / `make sbom`      | Trivy images + repository; CycloneDX SBOMs in `sbom/`.                                                                                                                                                                                                          |

Other security scenarios live next to the features: `tests/isolation` (RLS as
`sep_app`), `tests/integration` (authorization matrix, token forgery, webhook
signatures and replay, Git gateway, search isolation), unit tests in each package.

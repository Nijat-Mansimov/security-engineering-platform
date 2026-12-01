# Detection rules

Rules live in Git repositories on the platform. Every push to the default
branch is indexed (ADR-0013). Two formats are recognised; any other YAML file is
ignored.

## `sep.detection/v1`

Universal metadata around a query that stays in its native dialect.
JSON Schema: [`sep-detection-v1.schema.json`](sep-detection-v1.schema.json)
(use it in editors and CI). Example: [`examples/lsass-access.xql.yml`](examples/lsass-access.xql.yml).

| Field                                                     | Required    | Notes                                                                                          |
| --------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `schema`                                                  | ✔           | `sep.detection/v1`                                                                             |
| `id`                                                      | ✔           | Stable rule id, 3–64 chars `[A-Za-z0-9._:-]`; a UUID is recommended. Unique per repository.    |
| `name`                                                    | ✔           | ≤ 255 chars                                                                                    |
| `description`, `author`, `category`                       |             |                                                                                                |
| `severity`                                                | ✔           | `informational` · `low` · `medium` · `high` · `critical`                                       |
| `status`                                                  |             | `experimental` (default) · `test` · `stable` · `deprecated`                                    |
| `query.language`                                          | ✔           | `xql` · `spl` · `kql` · `aql` · `sigma` · `eql` · `esql` · `yara-l` · `lucene` · `sql`         |
| `query.dialect`                                           | recommended | `platform:language[@version]`, e.g. `cortex-xsiam:xql`, `splunk:spl`, `microsoft-sentinel:kql` |
| `query.text`                                              | ✔           | The native query (≤ 100 kB)                                                                    |
| `platforms`                                               |             | Target platforms                                                                               |
| `mitre.tactics` / `mitre.techniques`                      |             | `TA0006` / `T1003`, `T1003.001`. Tactics are derived from techniques when omitted.             |
| `telemetry`, `data_sources`                               |             | Required telemetry and data sources                                                            |
| `false_positives`, `references` (http/https URLs), `tags` |             |                                                                                                |

Unknown fields are rejected (strict schema).

## Sigma

Files with `title`, `logsource` and `detection` are treated as Sigma rules
(example: [`examples/encoded-powershell.sigma.yml`](examples/encoded-powershell.sigma.yml)).
Mapping: `id` → rule id (required), `title` → name, `level` → severity,
`status` (unsupported → deprecated), `tags: attack.tXXXX[.YYY]` → techniques,
`attack.<tactic>` / `attack.TA####` → tactics, other tags kept,
`logsource.category` → telemetry, `logsource.product/service` → data sources,
`falsepositives`, `references`. The whole Sigma document is stored as the query.

## Validation

| Status    | Meaning                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VALID`   | No findings                                                                                                                                                  |
| `WARNING` | Indexed, but e.g. unknown/revoked ATT&CK id, tactic not implied by techniques, no ATT&CK mapping, missing severity or dialect                                |
| `INVALID` | Schema/YAML errors, duplicate id (the file is reported, not indexed), or a previously valid file that no longer parses (the rule is kept and marked invalid) |

Query syntax is validated by the converter parsers (Phase 4).

- Single document: `POST /api/v1/tenants/{t}/repositories/{r}/rules/validate`
- A branch (e.g. pull request): `GET /api/v1/tenants/{t}/repositories/{r}/rules/validation?ref=<branch>`
- Last indexing run: `GET …/rules/index-status` (counts, invalid files, duplicates)

YAML safety: YAML 1.2 strict mode, unique keys, no custom tags, alias expansion
capped, single document, 256 KiB per file. Files under hidden directories
(`.github/`, `.forgejo/`, …) are ignored.

## MITRE ATT&CK®

The catalogue is built from the official MITRE ATT&CK STIX data
(`scripts/mitre/build-attack-catalog.mjs <version>`; current version and source
hash in `database/seeds/mitre/enterprise-attack.json`). ATT&CK® is a registered
trademark of The MITRE Corporation; data © The MITRE Corporation, reproduced
under the ATT&CK Terms of Use.

Updating: run the script with the new version, commit the JSON, deploy — the
seed step reloads the catalogue when version or hash changed.

# Field mappings

Mapping profiles live in `src/sep_converter/mappings/data/*.json` so they are
packaged with the engine (wheel and editable installs alike). Format and the
built-in sources are described in [docs/converter](../../docs/converter/README.md#field-mapping-profile).
Tenant-specific overrides are stored per organization in the platform
(`field_mappings` table, `/field-mappings` API), not here.

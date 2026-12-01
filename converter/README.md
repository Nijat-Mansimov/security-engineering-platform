# sep-converter-engine

Pure-Python query conversion engine (no runtime dependencies), independent of
HTTP. The FastAPI service in `apps/converter` exposes it. Behaviour, supported
subsets and modes: [docs/converter](../docs/converter/README.md); design:
[ADR-0014](../docs/adr/0014-query-converter-engine.md).

| Path                              | Purpose                                                       |
| --------------------------------- | ------------------------------------------------------------- |
| `src/sep_converter/core`          | Dialect id, tokens, expression AST, IR, diagnostics, limits   |
| `src/sep_converter/parsers`       | SPL, KQL, XQL lexers + recursive-descent parsers (AST)        |
| `src/sep_converter/translators`   | AST → IR lowering, scope checks, normalisation, field mapping |
| `src/sep_converter/generators`    | IR → SPL / KQL / XQL                                          |
| `src/sep_converter/ai`            | Provider-independent AI fallback protocol + prompt isolation  |
| `src/sep_converter/mappings/data` | Field / data-source mapping profiles (JSON)                   |
| `src/sep_converter/registry.py`   | Parser registry (dialect → parser, lowering, generator)       |
| `src/sep_converter/engine.py`     | Pipeline, modes, validation, AI fallback orchestration        |
| `tests/golden`                    | Golden conversion cases                                       |

```bash
pip install -e './converter[dev]'
pytest converter
SEP_GOLDEN_UPDATE=1 pytest converter/tests/test_golden.py   # regenerate, then review the diff
```

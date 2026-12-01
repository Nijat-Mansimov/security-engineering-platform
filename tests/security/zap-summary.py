"""Summarises a ZAP JSON report and fails on High-risk alerts (Phase 7 DAST)."""

import json
import sys
from collections import Counter

RISK = {"0": "Informational", "1": "Low", "2": "Medium", "3": "High"}

report = json.load(open(sys.argv[1], encoding="utf-8"))
counts: Counter[str] = Counter()
rows = []
for site in report.get("site", []):
    for alert in site.get("alerts", []):
        risk = RISK.get(str(alert.get("riskcode")), "?")
        counts[risk] += 1
        rows.append((int(alert.get("riskcode", 0)), risk, alert.get("name"), alert.get("count")))
for _, risk, name, count in sorted(rows, reverse=True):
    print(f"{risk:13} {name} ({count} instances)")
print("summary:", dict(counts))
sys.exit(1 if counts.get("High") else 0)

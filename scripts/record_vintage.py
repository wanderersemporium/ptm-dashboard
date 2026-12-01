#!/usr/bin/env python3
"""Append today's point-in-time readings to vintages.jsonl (one compact line per day).

Unlike the history lever's reconstruction (today's revised series truncated at
each date), these lines record exactly what the dashboard showed that morning.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
data = json.loads((ROOT / "data.json").read_text())
out = ROOT / "vintages.jsonl"

day = data["generatedAtLocal"][:10]
if out.exists() and any(json.loads(l).get("date") == day for l in out.read_text().splitlines() if l.strip()):
    print(f"vintage for {day} already recorded")
    raise SystemExit(0)

spx = data.get("spx") or {}
rec = {
    "date": day,
    "generatedAt": data["generatedAt"],
    "tide": data["tide"]["score"],
    "bias": data["tide"]["bias"],
    "divergence": (data["tide"].get("divergence") or {}).get("type"),
    "spx": spx.get("price"),
    "indicators": {
        i["id"]: {"value": i["value"], "signal": i["signal"], "asOf": i["asOf"], "w": i["effectiveWeight"]}
        for i in data["indicators"]
        if not str(i.get("source", "")).startswith("manual")      # nothing about a licensed reading, not even its sign
    },
}
with out.open("a") as f:
    f.write(json.dumps(rec, separators=(",", ":")) + "\n")
print(f"recorded vintage for {day}: tide {rec['tide']} ({rec['bias']})")

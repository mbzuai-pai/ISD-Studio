"""Collect the outcome of each claim a row script checks."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from codex_proto import env

RESULTS = ("Works", "Works with a change", "Fails", "Not tested")


@dataclass
class RowResults:
    row: str
    claims: list[dict[str, Any]] = field(default_factory=list)
    data: dict[str, Any] = field(default_factory=dict)

    def claim(self, name: str, result: str, evidence: str) -> None:
        assert result in RESULTS, result
        self.claims.append({"claim": name, "result": result, "evidence": evidence})
        print(f"[{result}] {name}: {evidence}")

    def save(self) -> Path:
        """Write the row's results; a rerun of part of a row replaces only the claims it repeats."""
        folder = env.scratch() / "results"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{self.row}.json"
        claims = list(self.claims)
        data = dict(self.data)
        if path.exists():
            old = json.loads(path.read_text())
            names = {c["claim"] for c in claims}
            claims = [c for c in old["claims"] if c["claim"] not in names] + claims
            data = {**old.get("data", {}), **data}
        path.write_text(
            json.dumps({"row": self.row, "claims": claims, "data": data}, indent=2)
        )
        print(f"saved {path.name}")
        return path

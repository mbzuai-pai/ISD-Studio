"""Load the release gate's pure helpers (packaging is not an importable package)."""

import importlib.util
from pathlib import Path
from typing import Any

PATH = Path(__file__).parents[2] / "packaging" / "check_scientific_validation.py"
REFERENCE = Path(__file__).parents[2] / "packaging" / "check_scientific_reference.py"


def load() -> Any:
    spec = importlib.util.spec_from_file_location("check_scientific_validation", PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

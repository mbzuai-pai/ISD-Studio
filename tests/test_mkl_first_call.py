"""Every Studio process that computes with a model makes one small MKL call first (D13).

The guard is in ``providers/mkl_first_call.py``. These tests check the helper itself with a
stand-in PyTorch, find every file under ``src/isd_studio`` and ``packaging`` that imports
PyTorch or RiboLoop, and start each process entry among them with stand-ins that stop at
the first use of either. A file that imports them must be listed here: as an entry, which
must apply the guard before anything else uses PyTorch or RiboLoop, or as an exemption
with a reason for each place it imports them.
"""

import ast
import io
import re
import runpy
import sys
from contextlib import suppress
from pathlib import Path
from typing import Any

import pytest

from isd_studio.providers.mkl_first_call import VALUES, mkl_first_call

ROOT = Path(__file__).resolve().parents[1]
GUARD = ROOT / "src" / "isd_studio" / "providers" / "mkl_first_call.py"
# PyTorch hands MKL at least this many elements per thread (aten/src/ATen/cpu/vml.h).
SHARE = 2048

# How to start each process entry; {sae} is a folder whose SAE helper uses PyTorch when
# loaded, {export} a JSON file. Inputs only need to reach the first use of PyTorch.
ENTRIES: dict[str, tuple[list[str], str]] = {
    "src/isd_studio/providers/models_worker.py": (
        ["predict", "160M-Beta", "model", "heads"],
        "{}",
    ),
    "src/isd_studio/providers/riboloop_worker.py": (
        ["predict", "model", "heads"],
        "ACGU",
    ),
    "src/isd_studio/probe_worker.py": (["train"], "{}"),
    "src/isd_studio/atlas/worker.py": (["{sae}", "backbone"], "{}"),
    "packaging/check_scientific_reference.py": ([], '{"op": "atlas"}'),
    "packaging/check_atlas.py": (["{export}", "{sae}", "backbone"], ""),
    "packaging/check_riboloop_reference.py": (["{export}", "resources"], ""),
    "packaging/check_model_embeddings.py": (["--reference", "10M-Alpha", "model"], ""),
    "packaging/check_prediction_workflows.py": (["--reference", "model", "heads"], ""),
    "packaging/benchmark.py": (["--worker"], '{"op": "forward"}'),
}

# Files that import PyTorch without computing with a model: one reason for each place
# they import it, in the order of the file.
EXEMPT: dict[str, tuple[str, ...]] = {
    "src/isd_studio/jobs_api.py": (
        (
            "The device check job multiplies a 2x2 matrix of small integers, which is "
            "exact, and calls no vector-math function; it loads no model."
        ),
    ),
    "src/isd_studio/providers/riboloop.py": (
        (
            "Setup's check of the installed build computes a product and a sigmoid of 16 "
            "values, fewer than one 2,048-element share, so nothing runs on several "
            "threads; it loads no model."
        ),
        "The device list asks PyTorch which devices it sees and computes nothing.",
    ),
    "packaging/check_scientific_validation.py": (
        "Prints the provider's PyTorch and transformers versions and computes nothing.",
    ),
}

LOADS = {"torch", "riboloop"}
INLINE = re.compile(r"^\s*(?:import\s+[\w\s,]*\btorch\b|from\s+torch\b)", re.MULTILINE)


def loading_sites(path: Path) -> list[int]:
    """Lines where this file imports PyTorch or RiboLoop, directly or in an inline script."""
    text = path.read_text(encoding="utf-8")
    if path.suffix != ".py":
        return [text.count("\n", 0, m.start()) + 1 for m in INLINE.finditer(text)]
    lines = []
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, ast.Import | ast.ImportFrom):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else []
            if isinstance(node, ast.ImportFrom) and node.level == 0:
                names = [node.module or ""]
            if any(name.split(".")[0] in LOADS for name in names):
                lines.append(node.lineno)
        elif isinstance(node, ast.Call):
            callee = getattr(node.func, "id", getattr(node.func, "attr", None))
            first = node.args[0] if node.args else None
            if (
                callee == "import_module"
                and isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and first.value.split(".")[0] in LOADS
            ):
                lines.append(node.lineno)
        elif (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and INLINE.search(node.value)
        ):
            lines.append(node.lineno)
    return sorted(lines)


def found() -> dict[str, list[int]]:
    files = [
        *(ROOT / "src" / "isd_studio").rglob("*.py"),
        *(ROOT / "packaging").rglob("*.py"),
        *(ROOT / "packaging").rglob("*.sh"),
    ]
    sites = {p.relative_to(ROOT).as_posix(): loading_sites(p) for p in files}
    return {name: lines for name, lines in sorted(sites.items()) if lines}


class Tensor:
    def __init__(self, size: int, dtype: str, device: str) -> None:
        self.size, self.dtype, self.device = size, dtype, device


class HelperTorch:
    """Just the PyTorch the guard needs; records each call."""

    float32 = "float32"

    def __init__(self) -> None:
        self.calls: list[tuple[str, int, str, str]] = []

    def arange(self, end: int, *, dtype: str, device: str) -> Tensor:
        self.calls.append(("arange", end, dtype, device))
        return Tensor(end, dtype, device)

    def sin(self, x: Tensor) -> Tensor:
        self.calls.append(("sin", x.size, x.dtype, x.device))
        return Tensor(x.size, x.dtype, x.device)


def test_the_guard_makes_one_small_float32_vector_math_call() -> None:
    torch = HelperTorch()
    assert mkl_first_call(torch) is torch
    computed = [call for call in torch.calls if call[0] != "arange"]
    assert computed == [("sin", VALUES, "float32", "cpu")]
    # Under one share, PyTorch makes the call on the calling thread.
    assert VALUES < SHARE


def test_the_guard_runs_on_pytorch() -> None:
    torch = pytest.importorskip("torch")
    assert mkl_first_call(torch) is torch


def test_every_file_that_imports_pytorch_is_guarded_or_exempt() -> None:
    sites = found()
    unlisted = sorted(set(sites) - set(ENTRIES) - set(EXEMPT))
    assert not unlisted, (
        f"{unlisted} import PyTorch or RiboLoop. Apply the MKL first-call guard at the "
        "process entry and add the file to ENTRIES, or add it to EXEMPT with a reason."
    )
    for name, reasons in EXEMPT.items():
        assert len(sites.get(name, [])) == len(reasons), (
            f"{name} imports PyTorch or RiboLoop at lines {sites.get(name)}; "
            f"EXEMPT gives reasons for {len(reasons)}. Guard the new one or explain it."
        )
    assert set(ENTRIES) <= set(sites), "An entry no longer imports PyTorch"


class Used(Exception):
    """Something other than the guard used PyTorch or RiboLoop."""


class Log:
    def __init__(self) -> None:
        self.guard: list[tuple[int, str, str]] = []
        self.uses: list[tuple[str, str, str, bool]] = []


class GuardOps:
    float32 = "float32"

    def __init__(self, log: Log) -> None:
        self.log = log

    def arange(self, end: int, *, dtype: str, device: str) -> Tensor:
        return Tensor(end, dtype, device)

    def sin(self, x: Tensor) -> None:
        self.log.guard.append((x.size, x.dtype, x.device))


class Stub:
    """Stands in for torch or riboloop: serves the guard and stops at any other use."""

    def __init__(self, name: str, log: Log) -> None:
        self.name, self.log = name, log

    def __getattr__(self, attr: str) -> Any:
        if attr.startswith("__"):
            raise AttributeError(attr)
        caller = Path(sys._getframe(1).f_code.co_filename).resolve()
        if self.name == "torch" and caller == GUARD:
            return getattr(GuardOps(self.log), attr)
        self.log.uses.append((self.name, attr, caller.name, bool(self.log.guard)))
        raise Used(f"{caller.name} used {self.name}.{attr}")


@pytest.mark.parametrize("entry", sorted(ENTRIES))
def test_each_entry_applies_the_guard_before_anything_else_uses_pytorch(
    entry: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    if entry == "packaging/benchmark.py" and sys.platform == "win32":
        pytest.skip("The benchmark imports the Unix-only resource module")
    log = Log()
    monkeypatch.setitem(sys.modules, "torch", Stub("torch", log))
    monkeypatch.setitem(sys.modules, "riboloop", Stub("riboloop", log))
    sae = tmp_path / "sae"
    sae.mkdir()
    # The released SAE helper imports PyTorch and uses it as it loads.
    (sae / "infer_sae.py").write_text("import torch\n\ntorch.manual_seed\n")
    export = tmp_path / "export.json"
    export.write_text("{}", encoding="utf-8")
    argv, stdin = ENTRIES[entry]
    path = ROOT / entry
    args = [a.format(sae=sae, export=export) for a in argv]
    monkeypatch.setattr(sys, "argv", [str(path), *args])
    monkeypatch.setattr(sys, "stdin", io.StringIO(stdin))
    # The entry stops at its first use of PyTorch or RiboLoop, or later on the stand-in
    # inputs; either way the guard must have run first, once.
    with suppress(Exception, SystemExit):
        runpy.run_path(str(path), run_name="__main__")
    assert log.guard == [(VALUES, "float32", "cpu")], log.uses
    assert all(after for *_, after in log.uses), log.uses

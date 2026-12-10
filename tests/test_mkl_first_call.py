"""Studio's model processes make one small MKL call before any model code (D13).

The guard is ``providers/mkl_first_call.py``. These tests check the helper with a
stand-in PyTorch, and check where it is applied:

- A scan of every ``.py`` and ``.sh`` file under ``src/isd_studio`` and ``packaging``
  finds the places that may load PyTorch (see ``scan``). Each must belong to a listed
  entry or be listed as exempt.
- Each entry's dispatch code (its ``__main__`` block and the functions listed with it)
  has a fingerprint, and each exemption is tied to the fingerprint of its site. Changing
  either fails here until someone checks it again and updates the fingerprint.
- Each entry is started for each of its sub-commands that runs in the provider's
  interpreter, with stand-ins for ``torch`` and ``riboloop`` that serve only the guard
  and stop at any other use. In a file with a PyTorch accessor, which other code may load
  by its path, each function that loads PyTorch or a released helper is called too.

The scan cannot find every way to load PyTorch. It does not see a module that imports it
indirectly (other than transformers), a path to a guarded script that is assembled at run
time, or code outside ``src/isd_studio`` and ``packaging``.
"""

import ast
import hashlib
import inspect
import io
import re
import runpy
import sys
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path, PurePosixPath
from typing import Any, NamedTuple

import pytest

from isd_studio.providers.mkl_first_call import VALUES, mkl_first_call

ROOT = Path(__file__).resolve().parents[1]
GUARD = ROOT / "src" / "isd_studio" / "providers" / "mkl_first_call.py"
# PyTorch hands MKL at least this many elements per thread (aten/src/ATen/cpu/vml.h).
SHARE = 2048


class Run(NamedTuple):
    argv: tuple[str, ...]
    stdin: str
    # False for a sub-command that must not load PyTorch at all.
    guarded: bool = True


class Entry(NamedTuple):
    """A process that computes with a model, how it dispatches, and how to start it."""

    dispatch: tuple[str, ...]
    fingerprint: str
    runs: tuple[Run, ...]


# {sae} is a folder whose released SAE helper uses PyTorch as it loads; {export} is a
# JSON file. Inputs only need to reach the first use of PyTorch or RiboLoop. Each entry
# lists every sub-command that runs in the provider's interpreter; the others run in
# Studio's and start these.
REFERENCE_OPS = (
    "checkpoint_info",
    "embed",
    "predict",
    "atlas",
    "atlas_precision",
    "published_examples",
)
ENTRIES: dict[str, Entry] = {
    "src/isd_studio/providers/models_worker.py": Entry(
        ("__main__", "main"),
        "0a411c3a67f0",
        tuple(
            Run((op, "160M-Beta", "model", "heads"), "{}")
            for op in ("predict", "embed")
        ),
    ),
    "src/isd_studio/providers/riboloop_worker.py": Entry(
        ("__main__", "main"),
        "95a907913e80",
        (
            Run(("predict", "model", "heads"), "ACGU"),
            Run(("download", "repo", "revision", "folder"), "", guarded=False),
        ),
    ),
    "src/isd_studio/probe_worker.py": Entry(
        ("__main__", "main"),
        "f6ac1122b4be",
        (Run(("train",), "{}"), Run(("apply",), "{}")),
    ),
    "src/isd_studio/atlas/worker.py": Entry(
        ("__main__",), "8cfe8591dd1b", (Run(("{sae}", "backbone"), "{}"),)
    ),
    "packaging/check_scientific_reference.py": Entry(
        ("__main__", "_torch"),
        "8e4a62a99ea8",
        tuple(Run((), f'{{"op": "{op}"}}') for op in REFERENCE_OPS),
    ),
    "packaging/check_atlas.py": Entry(
        ("__main__",), "dc9a4c6e06bf", (Run(("{export}", "{sae}", "backbone"), ""),)
    ),
    "packaging/check_riboloop_reference.py": Entry(
        ("__main__",), "1767ba39bbbb", (Run(("{export}", "resources"), ""),)
    ),
    "packaging/check_model_embeddings.py": Entry(
        ("__main__",), "96903860b51b", (Run(("--reference", "10M-Alpha", "model"), ""),)
    ),
    "packaging/check_prediction_workflows.py": Entry(
        ("__main__",), "a3aa4318ca87", (Run(("--reference", "model", "heads"), ""),)
    ),
    "packaging/benchmark.py": Entry(
        ("__main__", "main"),
        "7d056b1fd0fc",
        (
            Run(("--worker",), '{"op": "environment"}'),
            Run(("--worker",), '{"op": "forward"}'),
        ),
    ),
}

# Files that other code may load by path, and the function through which everything in
# them takes PyTorch. It applies the guard, once per loaded copy.
ACCESSORS = {"packaging/check_scientific_reference.py": "_torch"}


class Exemption(NamedTuple):
    file: str
    scope: str
    fingerprint: str
    reason: str


# Places that may load PyTorch outside an entry's own process code, each with the
# fingerprint of what was checked: the inline script itself, or the enclosing function.
EXEMPT = (
    Exemption(
        "src/isd_studio/jobs_api.py",
        "check_device",
        "f627493cd69d",
        "The device check job multiplies a 2x2 matrix of small integers, which is "
        "exact, and calls no vector-math function; it loads no model.",
    ),
    Exemption(
        "src/isd_studio/providers/riboloop.py",
        "verify_runtime",
        "7523761ef73c",
        "Setup's check of the installed build computes a product and a sigmoid of 16 "
        "values, fewer than one 2,048-element share, so nothing runs on several "
        "threads; it loads no model.",
    ),
    Exemption(
        "src/isd_studio/providers/riboloop.py",
        "_probe_devices",
        "c23efe60d926",
        "The device list asks PyTorch which devices it sees and computes nothing.",
    ),
    Exemption(
        "packaging/check_scientific_validation.py",
        "environment",
        "00249e6c9f1c",
        "Prints the provider's PyTorch and transformers versions and computes nothing.",
    ),
)

# --- The scan ------------------------------------------------------------------------

LIBRARIES = {"torch", "riboloop", "transformers", "saeflow"}
IMPORTERS = {"import_module", "__import__"}
BY_PATH = {
    "spec_from_file_location",
    "run_path",
    "SourceFileLoader",
    "load_source",
    "exec_module",
}
# A string that may hold an inline script (``python -c``) importing PyTorch: found
# anywhere in it, then confirmed by parsing the string or each piece of it.
INLINE = re.compile(
    r"\bimport\s+[\w\s,.]*\b(?:torch|riboloop|transformers)\b"
    r"|\bfrom\s+(?:torch|riboloop|transformers)\b"
    r"|\b(?:__import__|import_module)\s*\("
)
# For a piece that does not parse: an import statement at its start, or an importer call.
STATEMENT = re.compile(
    r"^(?:import\s+[\w\s,.]*\b(?:torch|riboloop|transformers)\b"
    r"|from\s+(?:torch|riboloop|transformers)\b)"
    r"|\b(?:__import__|import_module)\s*\("
)
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


class Site(NamedTuple):
    file: str
    line: int
    kind: str
    scope: str
    fingerprint: str


def loads_pytorch(module: str) -> bool:
    return module.split(".")[0] in LIBRARIES or module.startswith("safetensors.torch")


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def source(text: str, node: ast.AST) -> str:
    """The node's source without blank lines, comment lines or trailing spaces."""
    segment = ast.get_source_segment(text, node) or ""
    lines = (line.rstrip() for line in segment.split("\n"))
    return "\n".join(x for x in lines if x.strip() and not x.lstrip().startswith("#"))


def callee(node: ast.Call) -> str | None:
    name = getattr(node.func, "id", getattr(node.func, "attr", None))
    return name if isinstance(name, str) else None


def aliases(tree: ast.AST) -> tuple[set[str], set[str]]:
    """Names bound to an importer or a by-path loader, through imports and assignments."""
    importers, loaders = set(IMPORTERS), set(BY_PATH)
    changed = True
    while changed:
        changed = False
        for node in ast.walk(tree):
            pairs: list[tuple[str, str]] = []
            if isinstance(node, ast.ImportFrom):
                pairs = [(a.name, a.asname or a.name) for a in node.names]
            elif isinstance(node, ast.Assign) and isinstance(
                node.value, ast.Name | ast.Attribute
            ):
                value = getattr(node.value, "id", getattr(node.value, "attr", ""))
                pairs = [(value, t.id) for t in node.targets if isinstance(t, ast.Name)]
            for value, name in pairs:
                for group in (importers, loaders):
                    if value in group and name not in group:
                        group.add(name)
                        changed = True
    return importers, loaders


def imports_pytorch(node: ast.AST, importers: set[str]) -> bool:
    """Whether this node imports PyTorch or RiboLoop, or calls an importer on a name it
    cannot read."""
    if isinstance(node, ast.Import):
        return any(loads_pytorch(a.name) for a in node.names)
    if isinstance(node, ast.ImportFrom):
        return node.level == 0 and loads_pytorch(node.module or "")
    if isinstance(node, ast.Call) and callee(node) in importers:
        first = node.args[0] if node.args else None
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            return loads_pytorch(first.value)
        return True
    return False


def inline(value: str) -> bool:
    """Whether a string holds code that imports PyTorch or RiboLoop.

    The whole string is parsed as Python if it can be; otherwise each piece between
    newlines, semicolons and quotes is, so that a shell line such as
    ``python -c "import sys; import torch"`` is read too.
    """
    if not INLINE.search(value):
        return False
    try:
        return code_imports_pytorch(ast.parse(value))
    except SyntaxError:
        pass
    for piece in (p.strip() for p in re.split(r"[\n;'\"`]", value)):
        try:
            if code_imports_pytorch(ast.parse(piece)):
                return True
        except SyntaxError:
            if STATEMENT.search(piece):
                return True
    return False


def code_imports_pytorch(tree: ast.AST) -> bool:
    importers, _ = aliases(tree)
    return any(
        imports_pytorch(n, importers)
        or (
            isinstance(n, ast.Constant) and isinstance(n.value, str) and inline(n.value)
        )
        for n in ast.walk(tree)
    )


def scan(path: Path) -> list[Site]:
    """The places in this file that may load PyTorch, each with its fingerprint."""
    name = path.relative_to(ROOT).as_posix()
    text = path.read_text(encoding="utf-8")
    if path.suffix != ".py":
        return [
            Site(name, number, "inline", "<script>", digest(line.strip()))
            for number, line in enumerate(text.splitlines(), 1)
            if inline(line)
        ]
    tree = ast.parse(text)
    importers, loaders = aliases(tree)
    loads_by_path = any(
        isinstance(n, ast.Call) and callee(n) in loaders for n in ast.walk(tree)
    )
    guarded = {PurePosixPath(entry).name for entry in ENTRIES}
    sites: list[Site] = []

    def visit(node: ast.AST, scope: str, owner: ast.AST | None) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, FUNCTIONS):
                inner = child.name if scope == "<module>" else f"{scope}.{child.name}"
                visit(child, inner, child)
                continue
            # The enclosing function, or at module level the top-level statement.
            here = owner or child
            line = getattr(child, "lineno", 0)
            if imports_pytorch(child, importers):
                is_import = isinstance(child, ast.Import | ast.ImportFrom)
                kind = "import" if is_import else "call"
                sites.append(Site(name, line, kind, scope, digest(source(text, here))))
            elif isinstance(child, ast.Constant) and isinstance(child.value, str):
                value = child.value
                target = PurePosixPath(value.replace("\\", "/")).name
                if loads_by_path and target in guarded and len(value.split()) == 1:
                    fingerprint = digest(source(text, here))
                    sites.append(Site(name, line, "by-path", scope, fingerprint))
                elif inline(value):
                    sites.append(Site(name, line, "inline", scope, digest(value)))
            visit(child, scope, here)

    visit(tree, "<module>", None)
    return sites


def every_site() -> list[Site]:
    files = [
        *(ROOT / "src" / "isd_studio").rglob("*.py"),
        *(ROOT / "packaging").rglob("*.py"),
        *(ROOT / "packaging").rglob("*.sh"),
    ]
    return [site for path in sorted(files) for site in scan(path)]


def dispatch(path: Path, names: tuple[str, ...]) -> str:
    """The fingerprint of an entry's ``__main__`` block and named top-level functions."""
    text = path.read_text(encoding="utf-8")
    parts = {}
    for node in ast.parse(text).body:
        if isinstance(node, ast.If) and "__main__" in ast.unparse(node.test):
            parts["__main__"] = source(text, node)
        elif isinstance(node, ast.FunctionDef):
            parts[node.name] = source(text, node)
    return digest("\n---\n".join(parts[name] for name in names))


def describe(site: Site) -> str:
    return f"{site.file}:{site.line} {site.kind} in {site.scope} ({site.fingerprint})"


# --- The helper ----------------------------------------------------------------------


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


# --- Where it is applied -------------------------------------------------------------


def test_each_place_that_may_load_pytorch_is_in_an_entry_or_exempt() -> None:
    sites = every_site()
    exempt = {(e.file, e.fingerprint) for e in EXEMPT}
    # An entry's own imports are checked by starting it; an inline script, or loading a
    # guarded script by path, runs code that the entry's guard does not cover.
    unexplained = [
        describe(site)
        for site in sites
        if not (site.file in ENTRIES and site.kind in ("import", "call"))
        and (site.file, site.fingerprint) not in exempt
    ]
    assert not unexplained, (
        "These places may load PyTorch outside a listed entry: "
        f"{unexplained}. Apply the MKL first-call guard and list the process in "
        "ENTRIES, or, if it computes nothing with a model, add an exemption with the "
        "fingerprint and a reason."
    )
    stale = exempt - {(site.file, site.fingerprint) for site in sites}
    assert not stale, f"Exemptions whose site changed or is gone: {sorted(stale)}"
    files = {site.file for site in sites}
    assert set(ENTRIES) <= files, "An entry no longer imports PyTorch"


@pytest.mark.parametrize("entry", sorted(ENTRIES))
def test_each_entry_dispatches_as_when_it_was_checked(entry: str) -> None:
    expected = ENTRIES[entry]
    assert dispatch(ROOT / entry, expected.dispatch) == expected.fingerprint, (
        f"{entry} changed how it dispatches ({', '.join(expected.dispatch)}). Check that "
        "every branch applies the guard before PyTorch or RiboLoop is used, add any new "
        "sub-command to its runs, then update the fingerprint."
    )


def accessors(path: Path) -> list[str]:
    """Top-level functions that return PyTorch imported by name."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    importers, _ = aliases(tree)
    return [
        node.name
        for node in tree.body
        if isinstance(node, ast.FunctionDef)
        and any(
            isinstance(r, ast.Return)
            and r.value is not None
            and any(
                isinstance(c, ast.Call)
                and imports_pytorch(c, importers)
                and ast.unparse(c).endswith("('torch')")
                for c in ast.walk(r.value)
            )
            for r in ast.walk(node)
        )
    ]


def test_files_with_a_pytorch_accessor_are_checked_when_loaded_by_path() -> None:
    files = [
        *(ROOT / "src" / "isd_studio").rglob("*.py"),
        *(ROOT / "packaging").rglob("*.py"),
    ]
    found = {
        p.relative_to(ROOT).as_posix(): names
        for p in sorted(files)
        if (names := accessors(p))
    }
    assert found == {name: [f] for name, f in ACCESSORS.items()}, (
        "A file has a function that returns PyTorch: apply the guard in it and list it "
        "in ACCESSORS, so that its other functions are checked when it is loaded by path."
    )


class Used(Exception):
    """Something other than the guard used PyTorch, RiboLoop or a stubbed library."""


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
    """Stands in for a library: serves the guard and stops at any other use."""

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


@pytest.fixture
def stubs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Log]:
    log = Log()
    for library in ("torch", "riboloop", "huggingface_hub"):
        monkeypatch.setitem(sys.modules, library, Stub(library, log))
    sae = tmp_path / "sae"
    sae.mkdir()
    # The released SAE helper imports PyTorch and uses it as it loads.
    (sae / "infer_sae.py").write_text("import torch\n\ntorch.manual_seed\n")
    (tmp_path / "export.json").write_text("{}", encoding="utf-8")
    yield log


RUNS = [(e, i) for e in sorted(ENTRIES) for i in range(len(ENTRIES[e].runs))]


@pytest.mark.parametrize(("entry", "index"), RUNS)
def test_each_sub_command_applies_the_guard_before_anything_else_uses_pytorch(
    entry: str,
    index: int,
    stubs: Log,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if entry == "packaging/benchmark.py" and sys.platform == "win32":
        pytest.skip("The benchmark imports the Unix-only resource module")
    run = ENTRIES[entry].runs[index]
    path = ROOT / entry
    files = {"sae": tmp_path / "sae", "export": tmp_path / "export.json"}
    monkeypatch.setattr(
        sys, "argv", [str(path), *(a.format(**files) for a in run.argv)]
    )
    monkeypatch.setattr(sys, "stdin", io.StringIO(run.stdin))
    # The entry stops at its first use of a stubbed library, or later on the stand-in
    # inputs; either way the guard must have run first, once.
    with suppress(Exception, SystemExit):
        runpy.run_path(str(path), run_name="__main__")
    if not run.guarded:
        assert stubs.guard == [], stubs.uses
        assert all(use[0] not in ("torch", "riboloop") for use in stubs.uses)
        return
    assert stubs.guard == [(VALUES, "float32", "cpu")], stubs.uses
    assert all(after for *_, after in stubs.uses), stubs.uses


def loading_functions(name: str) -> list[str]:
    """Top-level functions of a file that import PyTorch or load a file by its path."""
    tree = ast.parse((ROOT / name).read_text(encoding="utf-8"))
    importers, loaders = aliases(tree)
    return [
        node.name
        for node in tree.body
        if isinstance(node, ast.FunctionDef)
        and any(
            imports_pytorch(n, importers)
            or (isinstance(n, ast.Call) and callee(n) in loaders)
            for n in ast.walk(node)
        )
    ]


LOADED = [(name, f) for name in sorted(ACCESSORS) for f in loading_functions(name)]


@pytest.mark.parametrize(("name", "function"), LOADED)
def test_a_file_loaded_by_path_applies_the_guard_before_model_code(
    name: str, function: str, stubs: Log, tmp_path: Path
) -> None:
    namespace = runpy.run_path(str(ROOT / name), run_name="loaded_by_path")
    call = namespace[function]
    required = [
        p for p in inspect.signature(call).parameters.values() if p.default is p.empty
    ]
    with suppress(Exception):
        call(*[str(tmp_path / "sae")] * len(required))
    assert stubs.guard == [(VALUES, "float32", "cpu")], stubs.uses
    assert all(after for *_, after in stubs.uses), stubs.uses

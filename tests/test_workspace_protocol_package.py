"""How the protocol package sits in the distribution (ADR 0003, section 7).

* ``isd_workspace_protocol`` imports nothing from ``isd_studio`` or ``isd_agent_bridge``.
* Importing ``isd_studio.client`` or ``isd_studio.cli`` does not import it, so pydantic
  stays out of the base install, in the ``runtime`` and ``mcp`` extras.
* ``pyproject.toml`` lists the package for the wheel, and the wheel check reads that list.
"""

import ast
import importlib
import json
import subprocess
import sys
import textwrap
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "src/isd_workspace_protocol"
PACKAGING = ROOT / "packaging"
FORBIDDEN = {"isd_studio", "isd_agent_bridge"}


def load_packaging(name: str):  # type: ignore[no-untyped-def]
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module(name)
    finally:
        sys.path.remove(str(PACKAGING))


def forbidden_imports(source: str) -> list[str]:
    """Names of ``isd_studio`` and ``isd_agent_bridge`` modules ``source`` imports,
    anywhere in it (inside a function too)."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            names = [node.module or ""]
        else:
            continue
        found += [n for n in names if n.split(".")[0] in FORBIDDEN]
    return found


def test_the_scan_finds_imports_wherever_they_stand() -> None:
    assert forbidden_imports("import isd_studio.client") == ["isd_studio.client"]
    assert forbidden_imports("from isd_agent_bridge import x") == ["isd_agent_bridge"]
    source = "def f():\n    from isd_studio.paths import data_directory\n"
    assert forbidden_imports(source) == ["isd_studio.paths"]
    assert forbidden_imports("import isd_workspace_protocol\nimport os") == []


def test_the_protocol_package_imports_nothing_from_studio_or_the_bridge() -> None:
    sources = sorted(PACKAGE.rglob("*.py"))
    assert len(sources) >= 6
    for path in sources:
        assert forbidden_imports(path.read_text(encoding="utf-8")) == [], path.name


def test_importing_the_protocol_package_loads_no_studio_module() -> None:
    code = textwrap.dedent(
        """
        import sys
        import isd_workspace_protocol
        loaded = sorted(m for m in sys.modules if m.split(".")[0] in {"isd_studio", "isd_agent_bridge"})
        assert not loaded, loaded
        """
    )
    run = subprocess.run(
        [sys.executable, "-I", "-c", code], check=False, capture_output=True, text=True
    )
    assert run.returncode == 0, run.stderr


@pytest.mark.parametrize(
    "module", ["isd_studio", "isd_studio.client", "isd_studio.cli"]
)
def test_the_base_install_works_without_pydantic(module: str) -> None:
    """With pydantic made unimportable, the SDK and the CLI still import, and neither
    brings in the protocol package."""
    code = textwrap.dedent(
        f"""
        import sys
        sys.modules["pydantic"] = None  # any import of pydantic now raises ImportError
        sys.modules["pydantic_core"] = None
        import importlib
        importlib.import_module({module!r})
        loaded = sorted(m for m in sys.modules if m.split(".")[0] in {{"isd_workspace_protocol", "isd_agent_bridge"}})
        assert not loaded, loaded
        """
    )
    run = subprocess.run(
        [sys.executable, "-I", "-c", code], check=False, capture_output=True, text=True
    )
    assert run.returncode == 0, run.stderr


def test_the_protocol_package_needs_pydantic() -> None:
    code = textwrap.dedent(
        """
        import sys
        sys.modules["pydantic"] = None
        try:
            import isd_workspace_protocol
        except ImportError:
            sys.exit(0)
        sys.exit("imported without pydantic")
        """
    )
    run = subprocess.run(
        [sys.executable, "-I", "-c", code], check=False, capture_output=True, text=True
    )
    assert run.returncode == 0, run.stderr


def test_pyproject_lists_the_package_and_names_pydantic_in_two_extras() -> None:
    config = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    modules = config["tool"]["uv"]["build-backend"]["module-name"]
    assert {"isd_studio", "isd_workspace_protocol"} <= set(modules)
    extras = config["project"]["optional-dependencies"]
    for name in ("runtime", "mcp"):
        assert any(r.startswith("pydantic") for r in extras[name]), name
    # Nothing in the base install and nothing in the cli extra needs it.
    base = config["project"].get("dependencies", []) + extras["cli"]
    assert not [r for r in base if r.startswith("pydantic")]
    for package in modules:
        assert (ROOT / "src" / package / "__init__.py").is_file(), package


def test_the_wheel_check_reads_that_list_and_names_what_is_missing() -> None:
    check = load_packaging("check_wheel_packages")
    packages = check.listed_packages()
    assert "isd_workspace_protocol" in packages
    wheel = [f"{p}/__init__.py" for p in packages] + list(check.DATA_FILES)
    wheel += ["isd_studio-1.0.0.dist-info/METADATA"]
    assert check.problems(wheel, packages) == []
    without_one = [
        n for n in wheel if not n.startswith("isd_workspace_protocol/__init__")
    ]
    assert check.problems(without_one, packages) == [
        "the wheel has no isd_workspace_protocol/__init__.py"
    ]
    assert check.problems([*wheel, "stray/x.py"], packages) == [
        "the wheel holds stray, which pyproject.toml does not list"
    ]
    assert check.problems([*wheel, "stray.py"], packages) == [
        "the wheel holds stray.py, which pyproject.toml does not list"
    ]
    without_data = [n for n in wheel if n not in check.DATA_FILES]
    assert check.problems(without_data, packages) == [
        f"the wheel has no {name}" for name in check.DATA_FILES
    ]
    # each package's schema is checked on its own
    for name in check.DATA_FILES:
        assert check.problems([n for n in wheel if n != name], packages) == [
            f"the wheel has no {name}"
        ]
    # A package that the list gains later is checked the same way. The agent bridge
    # is listed now, so a name that no list has stands for the next one.
    assert check.problems(wheel, [*packages, "isd_next_package"]) == [
        "the wheel has no isd_next_package/__init__.py"
    ]


def test_the_committed_schema_ships_as_package_data() -> None:
    schema = (PACKAGE / "schema/workspace-protocol.schema.json").read_text(
        encoding="utf-8"
    )
    assert json.loads(schema)["$defs"]["Command"]["type"] == "object"

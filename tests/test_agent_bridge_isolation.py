"""The bridge never imports ``isd_studio`` (ADR 0002, section 1).

What the bridge needs from the service, the service passes in. Two tests keep it so.
One imports the package in a fresh interpreter, as the ADR says, and finds no
``isd_studio`` module loaded. The other reads the sources, because an import inside a
function or under ``TYPE_CHECKING`` is not run by the first.
"""

import ast
import json
import re
import subprocess
import sys
import textwrap
from pathlib import Path

import isd_agent_bridge

PACKAGE = Path(isd_agent_bridge.__file__).resolve().parent

# Run in a fresh interpreter: import the package and each of its modules, then say
# which modules of ``isd_studio`` are loaded.
IMPORT_AND_LIST = textwrap.dedent(
    """
    import importlib, json, pkgutil, sys

    {before}
    import isd_agent_bridge

    for module in pkgutil.walk_packages(isd_agent_bridge.__path__, "isd_agent_bridge."):
        importlib.import_module(module.name)

    print(json.dumps(sorted(
        name for name in sys.modules
        if name == "isd_studio" or name.startswith("isd_studio.")
    )))
    """
)


def loaded_after_import(tmp_path: Path, before: str = "") -> list[str]:
    result = subprocess.run(
        [sys.executable, "-I", "-c", IMPORT_AND_LIST.format(before=before)],
        capture_output=True,
        text=True,
        cwd=tmp_path,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    loaded: list[str] = json.loads(result.stdout)
    return loaded


def test_importing_the_bridge_in_a_fresh_interpreter_loads_no_isd_studio(
    tmp_path: Path,
) -> None:
    assert loaded_after_import(tmp_path) == []


def test_the_fresh_interpreter_check_would_see_isd_studio_if_it_were_loaded(
    tmp_path: Path,
) -> None:
    # A control: the same script, told to import it first, finds it.
    assert "isd_studio" in loaded_after_import(tmp_path, before="import isd_studio")


def isd_studio_imports(source: str) -> list[str]:
    found: list[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            found += [
                a.name for a in node.names if a.name.split(".")[0] == "isd_studio"
            ]
        elif (
            isinstance(node, ast.ImportFrom)
            and node.level == 0
            and (node.module or "").split(".")[0] == "isd_studio"
        ):
            found.append(node.module or "")
        elif (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and re.fullmatch(r"isd_studio(\.\w+)*", node.value)
        ):
            found.append(
                node.value
            )  # importlib.import_module("isd_studio.x"), __import__
    return found


def test_no_source_of_the_bridge_imports_isd_studio_anywhere() -> None:
    sources = sorted(PACKAGE.rglob("*.py"))
    assert PACKAGE / "interface.py" in sources
    offenders = {
        str(path.relative_to(PACKAGE)): names
        for path in sources
        if (names := isd_studio_imports(path.read_text(encoding="utf-8")))
    }
    assert offenders == {}


def test_the_source_check_sees_a_lazy_import_and_one_under_type_checking() -> None:
    lazy = "def f():\n    from isd_studio.paths import data_dir\n    return data_dir\n"
    typing_only = (
        "from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import isd_studio\n"
    )
    assert isd_studio_imports(lazy) == ["isd_studio.paths"]
    assert isd_studio_imports(typing_only) == ["isd_studio"]
    assert (
        isd_studio_imports("import isd_studio_other\nfrom . import interface\n") == []
    )


def test_the_source_check_sees_an_import_by_name() -> None:
    by_importlib = (
        "def f():\n    import importlib\n"
        '    return importlib.import_module("isd_studio.paths")\n'
    )
    by_builtin = 'def f():\n    return __import__("isd_studio")\n'
    assert isd_studio_imports(by_importlib) == ["isd_studio.paths"]
    assert isd_studio_imports(by_builtin) == ["isd_studio"]
    # prose that merely mentions it is not an import
    assert isd_studio_imports('"""Never imports isd_studio."""\n') == []

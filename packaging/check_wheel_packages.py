"""Check that a wheel holds every import package `pyproject.toml` lists, and no other.

    python packaging/check_wheel_packages.py dist/isd_studio-*.whl

``[tool.uv.build-backend] module-name`` lists the import packages of the one wheel
(ADR 0003, section 7): ``isd_studio``, ``isd_workspace_protocol`` and
``isd_agent_bridge``. The check reads that list and the wheel's file
list, so it needs none of their extras: ``isd_workspace_protocol`` cannot be imported
without pydantic, which the base install does not have. For each listed package the
wheel must hold its ``__init__.py``; no other top-level package may be in it; and the
data files that code reads at run time must be there too.
"""

import sys
import tomllib
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Files that are not code and that something reads at run time or from outside.
DATA_FILES = (
    "isd_workspace_protocol/schema/workspace-protocol.schema.json",
    "isd_agent_bridge/schema/bridge.schema.json",
    "isd_studio/skills/isd-find-project-data-and-results/SKILL.md",
)


def listed_packages(pyproject: Path = ROOT / "pyproject.toml") -> list[str]:
    config = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    name = config["tool"]["uv"]["build-backend"]["module-name"]
    return [name] if isinstance(name, str) else list(name)


def problems(wheel_files: list[str], packages: list[str]) -> list[str]:
    """What is wrong with a wheel's file list, as one line each."""
    found: list[str] = []
    names = set(wheel_files)
    for package in packages:
        if f"{package}/__init__.py" not in names:
            found.append(f"the wheel has no {package}/__init__.py")
    tops = {n.split("/")[0] for n in names if "/" in n}
    tops |= {n for n in names if n.endswith(".py") and "/" not in n}
    for top in sorted(tops):
        if not top.endswith(".dist-info") and top not in packages:
            found.append(f"the wheel holds {top}, which pyproject.toml does not list")
    for path in DATA_FILES:
        if path.split("/")[0] in packages and path not in names:
            found.append(f"the wheel has no {path}")
    return found


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    packages = listed_packages()
    with zipfile.ZipFile(argv[0]) as wheel:
        files = wheel.namelist()
    found = problems(files, packages)
    for line in found:
        print(line, file=sys.stderr)
    if not found:
        print(f"{Path(argv[0]).name}: holds {', '.join(packages)}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

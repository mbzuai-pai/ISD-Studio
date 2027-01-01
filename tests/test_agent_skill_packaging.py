"""A built Studio has the Agent Skills, which are part of ``isd_studio`` (ADR 0022): the
desktop's service by a line of its spec, and the wheel as ``uv_build`` takes the package,
which its check holds to."""

import importlib
import runpy
import sys
import types
from pathlib import Path
from typing import Any

import pytest

from isd_studio import agent_skills

ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"


def test_the_sidecars_spec_takes_the_skills_as_package_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hooks: Any = types.ModuleType("PyInstaller.utils.hooks")
    hooks.collect_submodules = lambda name: []
    for name in ("PyInstaller", "PyInstaller.utils"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.hooks", hooks)
    taken: dict[str, Any] = {}

    class Enough(Exception):
        pass

    def analysis(scripts: list[str], **options: Any) -> None:
        taken.update(options)
        raise Enough  # before the spec writes anything

    with pytest.raises(Enough):
        runpy.run_path(
            str(PACKAGING / "isd-runtime.spec"),
            init_globals={"SPECPATH": str(PACKAGING), "Analysis": analysis},
        )
    # where the frozen service looks: beside isd_studio/agent_skills.py
    assert (str(agent_skills.SKILLS), "isd_studio/skills") in taken["datas"]
    assert any(source.endswith("probe_worker.py") for source, _ in taken["datas"])


def test_the_wheel_check_asks_for_a_skill() -> None:
    sys.path.insert(0, str(PACKAGING))
    try:
        check = importlib.import_module("check_wheel_packages")
    finally:
        sys.path.remove(str(PACKAGING))
    skills = [n for n in check.DATA_FILES if n.startswith("isd_studio/skills/")]
    assert skills and all((ROOT / "src" / name).is_file() for name in skills)

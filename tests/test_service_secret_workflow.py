"""The Service secret workflow runs when the code it tests changes.

It runs the service-secret tests on macOS and Windows only for pull requests that
touch the paths in its filter, so a path that is renamed or removed would silently
stop it. Every listed path must exist, and the code and tests it exercises must stay
listed.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github/workflows/service-secret.yml"


def filtered_paths() -> list[str]:
    text = WORKFLOW.read_text(encoding="utf-8")
    block = re.search(r"^    paths:\n((?:      - .*\n)+)", text, re.MULTILINE)
    assert block, "the pull_request trigger has no paths filter"
    return re.findall(r"^      - '([^']+)'$", block[1], re.MULTILINE)


def test_every_filtered_path_exists() -> None:
    paths = filtered_paths()
    assert paths
    assert [path for path in paths if not (ROOT / path).is_file()] == []


def test_the_code_and_tests_it_exercises_are_filtered() -> None:
    assert {
        "src/isd_studio/service_secret.py",
        "src/isd_studio/client.py",
        "src/isd_studio/runtime.py",
        "src/isd_studio/cli/app.py",
        "tests/test_service_secret.py",
        "tests/conftest.py",
        "uv.lock",
        ".github/workflows/service-secret.yml",
    } <= set(filtered_paths())


def test_it_also_runs_on_every_push_to_main() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    push = re.search(r"^  push:\n((?:    .*\n)+)", text, re.MULTILINE)
    assert push and "branches: [main]" in push[1] and "paths" not in push[1]

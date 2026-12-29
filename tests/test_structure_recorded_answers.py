"""The recorded answers that the window's tests read are what the service answers now.

``packaging/record_structure_answers.py`` writes them. Where a change of the service or
of the structure files changes an answer, this test is red until the file is written
again.
"""

import difflib
import importlib
import sys
from pathlib import Path
from typing import Any

import pytest

from isd_workspace_protocol.structures import ModelStructure, SecondaryStructure

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"
AGAIN = "python packaging/record_structure_answers.py"


@pytest.fixture(scope="module")
def recorder() -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("record_structure_answers")
    finally:
        sys.path.remove(str(PACKAGING))


def test_the_file_is_what_the_service_answers_now(
    recorder: Any, private_data_directory: Path, tmp_path: Path
) -> None:
    recorder.write(tmp_path, private_data_directory)
    now = (tmp_path / "hairpin.json").read_text("utf-8")
    kept = (recorder.OUT / "hairpin.json").read_text("utf-8")
    changed = "".join(
        difflib.unified_diff(
            kept.splitlines(keepends=True),
            now.splitlines(keepends=True),
            "hairpin.json",
            "recorded now",
        )
    )
    assert not changed, f"write the file again: {AGAIN}\n{changed[:4000]}"

    answered = recorder.answers(tmp_path / "again")
    model = ModelStructure.model_validate(answered["model"])
    assert model.map is not None and [c.chain for c in model.map.chains] == ["A", "B"]
    secondary = SecondaryStructure.model_validate(answered["secondary"])
    # The window takes the last note to say why the two differ.
    assert secondary.matches is False
    assert secondary.notes[-1].startswith("The sequence in the file differs")

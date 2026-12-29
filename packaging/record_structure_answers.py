"""Record what the service answers about the structure files of the tests, for the tests
of the window that reads such an answer.

    python packaging/record_structure_answers.py            # write the file again
    python packaging/record_structure_answers.py --out DIR  # write it somewhere else

It registers ``tests/fixtures/structures/hairpin.pdb`` and ``hairpin.dbn`` in a project
of a temporary folder, asks ``GET /workspace/projects/{project}/structure`` about each
with the record that they are of, and writes both answers into
``apps/desktop/tests/fixtures/structures/hairpin.json``. It needs the development
dependencies.

So that the same code gives the same bytes: the project's ID, the lineage and the hashes
of the pins are replaced by fixed values.
``tests/test_structure_recorded_answers.py`` records again and compares.
"""

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from fastapi import FastAPI
from fastapi.testclient import TestClient

from isd_studio.changes_api import Reader
from isd_studio.structures_api import structures_router
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.state import Actor

STRUCTURES = ROOT / "tests/fixtures/structures"
OUT = ROOT / "apps/desktop/tests/fixtures/structures"
RECORD = "GGCACGAAAGUGCC"
"""The sequence of the record ``HP-001``, which the model is of."""
ABOUT = (
    "What the service answers about tests/fixtures/structures, "
    "written by packaging/record_structure_answers.py."
)
_UUID = "00000000-0000-4000-8000-000000000000"
_LINEAGE = "00000000"


def answers(work: Path) -> dict[str, Any]:
    """Both answers, asked of a project that is made in ``work``. The folders that the
    environment names for Studio's projects and data have to be the caller's own."""
    projects = Projects(work, port=4100, detector=lambda folder: [])
    local = Actor(kind="local")
    try:
        content = Content(projects)
        number = content.create_project("Lab", actor=local)["id"]
        assert isinstance(number, int)
        content.import_dataset(
            number,
            filename="hairpin.csv",
            text=f"id,sequence\nHP-001,{RECORD}\n",
            actor=local,
        )
        uuid = str(projects.get(number).uuid)
        app = FastAPI()
        app.include_router(
            structures_router(projects, lambda: Reader(Actor(kind="person")))
        )
        found: dict[str, Any] = {}
        with TestClient(app) as client:
            for key, name in (("model", "hairpin.pdb"), ("secondary", "hairpin.dbn")):
                file = projects.get(number).folder / key / name
                file.parent.mkdir()
                file.write_bytes((STRUCTURES / name).read_bytes())
                _, (artifact,) = content.save_experiment(
                    number, 1, key, [(name, "report", file)], actor=local
                )
                reply = client.get(
                    f"/workspace/projects/{number}/structure",
                    params={
                        "ref": f"isd://{uuid}/artifact/{artifact}",
                        "of": f"isd://{uuid}/dataset/1/record/HP-001",
                    },
                )
                reply.raise_for_status()
                found[key] = reply.json()
        return _stable(found, uuid)
    finally:
        projects.close()


def _stable(found: dict[str, Any], uuid: str) -> dict[str, Any]:
    text = json.dumps(found).replace(uuid, _UUID)
    text = re.sub(r"sha256:[0-9a-f]{64}", f"sha256:{'0' * 64}", text)
    for lineage in {answer["lineage"] for answer in found.values()}:
        text = text.replace(lineage, _LINEAGE)
    stable: dict[str, Any] = json.loads(text)
    return stable


def _written(value: Any, indent: str = "") -> str:
    """JSON with a list of plain values on one line, so that an atom is one line."""
    inner = indent + "\t"
    if isinstance(value, dict) and value:
        lines = [
            f"{inner}{json.dumps(k)}: {_written(v, inner)}" for k, v in value.items()
        ]
        return "{\n" + ",\n".join(lines) + f"\n{indent}}}"
    if isinstance(value, list) and any(isinstance(v, (dict, list)) for v in value):
        lines = [inner + _written(v, inner) for v in value]
        return "[\n" + ",\n".join(lines) + f"\n{indent}]"
    return json.dumps(value, ensure_ascii=False)


def write(out: Path, work: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    recorded = {"about": ABOUT, **answers(work)}
    (out / "hairpin.json").write_text(
        _written(recorded) + "\n", encoding="utf-8", newline="\n"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT)
    out = parser.parse_args().out
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        for variable, name in (
            ("ISD_STUDIO_DATA_DIR", "data"),
            ("ISD_STUDIO_PROJECTS_DIR", "projects"),
        ):
            (work / name).mkdir()
            os.environ[variable] = str(work / name)
        os.environ["ISD_STUDIO_CREDENTIAL_STORE"] = "none"
        write(out, work / "data")


if __name__ == "__main__":
    main()

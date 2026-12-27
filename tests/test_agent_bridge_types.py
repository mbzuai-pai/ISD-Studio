"""The window's TypeScript types of the agent bridge: the committed file is current, and
what their generator adds to the workspace protocol's."""

import importlib
import json
import re
import sys
from pathlib import Path
from typing import Any

import pytest

from isd_agent_bridge.payloads import EVENT_DATA, REQUEST_DETAIL, SCOPE_ITEMS

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def generator() -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("generate_agent_bridge_types")
    finally:
        sys.path.remove(str(PACKAGING))


def test_the_committed_file_is_what_the_schema_generates(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """``python packaging/generate_agent_bridge_types.py --check``. That the schema is
    what the models give is ``test_agent_bridge_models.py``'s to say."""
    assert generator().main(["--check"]) == 0, capsys.readouterr().err


def test_check_mode_fails_on_a_difference_and_write_mode_repairs_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    gen = generator()
    types_path = tmp_path / "types.ts"
    monkeypatch.setattr(gen, "TYPES_PATH", types_path)
    monkeypatch.setattr(gen, "ROOT", tmp_path)
    assert gen.main(["--check"]) == 1
    said = capsys.readouterr().err
    assert "types.ts is out of date" in said
    assert "packaging/generate_agent_bridge_types.py" in said
    assert not types_path.exists()  # --check writes nothing
    assert gen.main([]) == 0
    assert gen.main(["--check"]) == 0
    types_path.write_text(
        types_path.read_text(encoding="utf-8") + "// edited\n", encoding="utf-8"
    )
    assert gen.main(["--check"]) == 1


def test_every_definition_is_written_or_taken_from_the_protocol() -> None:
    gen = generator()
    types = gen.outputs()[gen.TYPES_PATH]
    taken = re.search(r'^import type \{ (.+) \} from "(.+)";$', types, re.MULTILINE)
    assert taken is not None and taken[2] == "../workspace-protocol/types"
    imported = set(taken[1].split(", "))
    assert imported == {"ResourceRef", "WorkspaceView"}
    written = set(re.findall(r"^export type (\w+) =", types, re.MULTILINE))
    defs = set(json.loads(gen.SCHEMA_PATH.read_text(encoding="utf-8"))["$defs"])
    assert not written & imported
    # what the protocol has and no type here points at is not imported either
    assert defs - written - imported == {"Actor", "OpenTab"}


@pytest.mark.parametrize(
    "holds,kinds,models,many",
    [
        ("BridgeEventData", "EVENT_KINDS", EVENT_DATA, ""),
        ("ApprovalRequestDetail", "REQUEST_KINDS", REQUEST_DETAIL, ""),
        ("SessionScopeItems", "SCOPE_KINDS", SCOPE_ITEMS, "[]"),
    ],
)
def test_each_union_has_the_kinds_and_models_of_the_python_maps(
    holds: str, kinds: str, models: dict[str, type], many: str
) -> None:
    gen = generator()
    types = gen.outputs()[gen.TYPES_PATH]
    table = re.search(rf"export type {holds} = \{{\n(.*?)\n\}};", types, re.DOTALL)
    assert table is not None
    rows = dict(line.strip(" \t;").split(": ") for line in table[1].splitlines())
    assert {kind.strip('"'): model for kind, model in rows.items()} == {
        kind: model.__name__ + many for kind, model in models.items()
    }
    listed = re.search(rf"export const {kinds}[^\[]*\[\n(.*?)\n\]\);", types, re.DOTALL)
    assert listed is not None
    assert [json.loads(row.strip(" \t,")) for row in listed[1].splitlines()] == sorted(
        models
    )


def test_a_kind_without_a_model_stops_the_generator() -> None:
    node = {
        "type": "object",
        "properties": {
            "kind": {"enum": ["a", "b"], "type": "string"},
            "data": {"type": "object"},
        },
    }
    with pytest.raises(ValueError, match="not those of its map"):
        generator().union_by_kind("BridgeEvent", node, {"a": "#/$defs/A"})


def test_a_field_of_any_value_is_unknown_wherever_it_stands() -> None:
    gen = generator()
    node = {
        "type": "object",
        "properties": {
            "a": {"default": None},
            "b": {"anyOf": [{"items": {}, "type": "array"}, {"type": "null"}]},
        },
        "required": ["b"],
    }
    assert gen.protocol.type_of(gen.any_as_unknown(node), "T") == (
        "{\n\ta?: unknown;\n\tb: unknown[] | null;\n}"
    )


def test_a_definition_that_differs_is_not_taken_nor_one_that_points_at_it() -> None:
    gen = generator()
    holds_a = {"type": "object", "properties": {"a": {"$ref": "#/$defs/A"}}}
    theirs = {"A": {"type": "string"}, "B": holds_a}
    assert gen.shared(theirs, theirs) == {"A", "B"}
    assert gen.shared({"A": {"type": "integer"}, "B": holds_a}, theirs) == set()

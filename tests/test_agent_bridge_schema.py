"""The committed JSON Schema of the bridge is what its models give."""

import json
from pathlib import Path

from isd_agent_bridge import index, interface, payloads, schema_export, wire


def test_the_committed_schema_is_current() -> None:
    committed = schema_export.SCHEMA_PATH.read_text(encoding="utf-8")
    assert committed == schema_export.render(), (
        "The bridge schema is out of date. Run "
        "`uv run --no-sync python -m isd_agent_bridge.schema_export --write` "
        "and commit the result."
    )


def test_the_check_command_fails_on_a_stale_file_and_the_write_command_fixes_it(
    tmp_path: Path,
) -> None:
    path = tmp_path / "schema" / "bridge.schema.json"
    assert schema_export.main(["--check", "--path", str(path)]) == 1  # missing

    assert schema_export.main(["--write", "--path", str(path)]) == 0
    assert schema_export.main(["--check", "--path", str(path)]) == 0

    stale = json.loads(path.read_text(encoding="utf-8"))
    del stale["$defs"]["ExecutionPolicy"]["properties"]["network"]
    path.write_text(
        json.dumps(stale, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    assert schema_export.main(["--check", "--path", str(path)]) == 1

    assert schema_export.main(["--write", "--path", str(path)]) == 0
    assert schema_export.main(["--check", "--path", str(path)]) == 0


def test_the_schema_holds_the_public_models_and_no_secret() -> None:
    schema = schema_export.build_schema()
    defs = schema["$defs"]
    for model in schema_export.PUBLIC_MODELS:
        assert model.__name__ in defs
    assert "ApprovalOption" in defs  # reached through ApprovalRequest
    assert "SessionSecrets" not in defs  # a secret never crosses to the panel
    assert "PreparedTurn" not in defs  # only the core hands this to an adapter
    assert "writeOnly" not in json.dumps(schema)  # no secret field of any model


def test_the_bridges_models_refuse_unknown_fields_and_the_protocols_are_its_own() -> (
    None
):
    definitions = schema_export.build_schema()["$defs"]
    ours = {
        name
        for module in (interface, payloads, index, wire)
        for name in definitions
        if getattr(getattr(module, name, None), "__module__", "") == module.__name__
    }
    for name in ours:
        assert definitions[name]["additionalProperties"] is False, name
    # What else is in the schema is the workspace protocol's, which describes itself:
    # its readers ignore fields they do not know (ADR 0003).
    assert set(definitions) - ours == {
        "Actor",
        "OpenTab",
        "ResourceRef",
        "WorkspaceView",
    }


def test_the_session_spec_and_the_turn_are_in_the_schema() -> None:
    definitions = schema_export.build_schema()["$defs"]
    assert {"SessionSpec", "SessionInfo", "UserTurn"} <= set(definitions)
    assert {"ReferenceAttachment", "WorkspaceViewAttachment"} <= set(definitions)
    assert definitions["SessionSpec"]["properties"]["project"] == {
        "$ref": "#/$defs/ResourceRef"
    }


def test_the_file_has_unix_line_endings_and_one_final_newline() -> None:
    text = schema_export.render()
    assert text.endswith("}\n") and not text.endswith("\n\n") and "\r" not in text
    assert json.loads(text)["title"] == "ISD Studio agent bridge"

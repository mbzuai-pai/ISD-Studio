"""The JSON Schema and TypeScript exports: the committed files are current, and the
TypeScript generator says what it does not understand instead of guessing."""

import importlib
import json
import re
import sys
from pathlib import Path
from typing import Any, get_args

import pytest

from isd_workspace_protocol import (
    MODELS,
    ActorKind,
    ErrorCode,
    ResultStatus,
    ShapeType,
    build_schema,
    load_schema,
)

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def generator() -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("generate_workspace_protocol")
    finally:
        sys.path.remove(str(PACKAGING))


def test_the_committed_files_are_what_the_models_generate() -> None:
    """The same check CI runs: ``python packaging/generate_workspace_protocol.py --check``."""
    gen = generator()
    outputs = gen.outputs()
    assert set(outputs) == {gen.SCHEMA_PATH, gen.TYPES_PATH}
    for path, text in outputs.items():
        assert path.read_text(encoding="utf-8") == text, (
            f"{path.name} is out of date: run packaging/generate_workspace_protocol.py"
        )
    assert load_schema() == build_schema()


def test_check_mode_fails_on_a_difference_and_write_mode_repairs_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    gen = generator()
    schema_path, types_path = tmp_path / "schema.json", tmp_path / "types.ts"
    monkeypatch.setattr(gen, "SCHEMA_PATH", schema_path)
    monkeypatch.setattr(gen, "TYPES_PATH", types_path)
    monkeypatch.setattr(gen, "ROOT", tmp_path)
    assert gen.main(["--check"]) == 1
    assert "schema.json is out of date" in capsys.readouterr().err
    assert not schema_path.exists()  # --check writes nothing
    assert gen.main([]) == 0
    assert gen.main(["--check"]) == 0
    types_path.write_text(
        types_path.read_text(encoding="utf-8") + "// edited\n", encoding="utf-8"
    )
    assert gen.main(["--check"]) == 1
    assert gen.main([]) == 0
    assert gen.main(["--check"]) == 0


def test_every_model_is_in_the_schema_and_the_types() -> None:
    gen = generator()
    schema = build_schema()
    types = gen.outputs()[gen.TYPES_PATH]
    for model in MODELS:
        assert model.__name__ in schema["$defs"]
        assert f"export type {model.__name__} =" in types
    assert set(schema["$defs"]) == {m.__name__ for m in MODELS}


def test_the_schema_requires_what_the_adr_examples_always_send() -> None:
    defs = build_schema()["$defs"]
    assert defs["Command"]["required"] == ["protocol", "id", "op"]
    assert defs["Command"]["additionalProperties"] is False
    assert defs["Result"]["required"] == ["command", "status", "rev", "refs", "error"]
    assert "additionalProperties" not in defs["Result"]  # a reader ignores new fields
    assert defs["ResourceRef"]["required"] == ["uri"]
    assert defs["Experiment"]["required"] == ["id", "name", "dataset_id", "artifacts"]
    target = defs["DatasetRecord"]["properties"]["target"]
    assert {"type": "string"} in target["anyOf"] and {"type": "null"} in target["anyOf"]


@pytest.mark.parametrize(
    "node,expected",
    [
        ({"type": "string"}, "string"),
        ({"type": "integer", "minimum": 0}, "number"),
        ({"type": "boolean"}, "boolean"),
        ({"const": 1, "type": "integer"}, "1"),
        ({"enum": ["a", "b"], "type": "string"}, '"a" | "b"'),
        ({"$ref": "#/$defs/Actor"}, "Actor"),
        ({"anyOf": [{"type": "null"}, {"type": "string"}]}, "string | null"),
        ({"type": "array", "items": {"type": "string"}}, "string[]"),
        (
            {
                "type": "array",
                "items": {"anyOf": [{"type": "integer"}, {"type": "number"}]},
            },
            "number[]",
        ),
        (
            {
                "type": "array",
                "items": {"anyOf": [{"type": "string"}, {"type": "null"}]},
            },
            "(string | null)[]",
        ),
        (
            {"type": "object", "additionalProperties": True},
            "{ [key: string]: unknown }",
        ),
        (
            {"type": "object", "additionalProperties": {"type": "integer"}},
            "{ [key: string]: number }",
        ),
        ({"allOf": [{"$ref": "#/$defs/Actor"}], "description": "x"}, "Actor"),
        (
            # A set a reader treats as open: the listed values, or any string.
            {"anyOf": [{"enum": ["a", "b"], "type": "string"}, {"type": "string"}]},
            '"a" | "b" | (string & Record<never, never>)',
        ),
        (
            {"anyOf": [{"const": "a", "type": "string"}, {"type": "string"}]},
            '"a" | (string & Record<never, never>)',
        ),
        (
            {
                "anyOf": [
                    {"enum": ["a"], "type": "string"},
                    {"type": "string"},
                    {"type": "null"},
                ]
            },
            '"a" | (string & Record<never, never>) | null',
        ),
        (
            {
                "type": "array",
                "items": {"anyOf": [{"enum": ["a"]}, {"type": "string"}]},
            },
            '("a" | (string & Record<never, never>))[]',
        ),
        (
            # Models that a property tells apart.
            {
                "oneOf": [{"$ref": "#/$defs/A"}, {"$ref": "#/$defs/B"}],
                "discriminator": {"propertyName": "type"},
            },
            "A | B",
        ),
        (
            {
                "type": "array",
                "prefixItems": [{"type": "integer"}, {"type": "string"}],
                "minItems": 2,
                "maxItems": 2,
            },
            "[number, string]",
        ),
    ],
)
def test_the_typescript_of_one_schema(node: dict[str, Any], expected: str) -> None:
    assert generator().type_of(node, "t") == expected


def test_an_object_lists_required_properties_first_and_marks_the_rest_optional() -> (
    None
):
    gen = generator()
    node = {
        "type": "object",
        "properties": {
            "a": {"type": "string", "description": "First.\nSecond line."},
            "b-c": {"type": "integer"},
        },
        "required": ["a"],
    }
    assert gen.type_of(node, "T") == (
        '{\n\t/**\n\t * First.\n\t * Second line.\n\t */\n\ta: string;\n\t"b-c"?: number;\n}'
    )


@pytest.mark.parametrize(
    "node",
    [
        {"type": "string", "contentEncoding": "base64"},
        {"oneOf": [{"type": "string"}, {"type": "integer"}]},
        {"$ref": "other.json#/Thing"},
        {"allOf": [{"type": "string"}, {"type": "integer"}]},
        {"type": "array", "prefixItems": [{"type": "string"}]},
        {
            "type": "object",
            "properties": {"a": {"type": "string"}},
            "additionalProperties": {"type": "string"},
        },
        {"type": "array"},
        {},
        {
            "anyOf": [{"type": "string"}],
            "type": "object",
            "properties": {"a": {"type": "string"}},
        },
        {"$ref": "#/$defs/X", "properties": {"a": {"type": "string"}}},
        {"enum": ["a"], "type": "array", "items": {"type": "string"}},
        {
            "oneOf": [{"type": "string"}, {"$ref": "#/$defs/A"}],
            "discriminator": {"propertyName": "type"},
        },
        {"oneOf": [{"$ref": "#/$defs/A"}, {"$ref": "#/$defs/B"}]},
        {"discriminator": {"propertyName": "type"}, "type": "string"},
        {"type": "array", "prefixItems": [{"type": "string"}], "minItems": 1},
        {
            "type": "array",
            "prefixItems": [{"type": "string"}],
            "items": {"type": "string"},
            "minItems": 1,
            "maxItems": 1,
        },
    ],
)
def test_the_generator_stops_at_what_it_does_not_understand(
    node: dict[str, Any],
) -> None:
    with pytest.raises((ValueError, KeyError)):
        generator().type_of(node, "t")


def test_a_deprecated_field_is_marked_for_editors() -> None:
    node = {
        "type": "object",
        "properties": {
            "a": {"type": "integer", "deprecated": True, "description": "Ignored."},
            "b": {"type": "integer", "deprecated": True},
        },
    }
    assert generator().object_type(node, "T") == (
        "{\n\t/**\n\t * Ignored.\n\t * @deprecated\n\t */\n\ta?: number;\n"
        "\t/** @deprecated */\n\tb?: number;\n}"
    )


def test_the_schema_file_is_plain_json_with_a_draft_2020_12_marker() -> None:
    schema = json.loads(generator().schema_text())
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert "$defs" in schema


@pytest.mark.parametrize(
    "model,field,known",
    [
        ("CommandError", "code", get_args(ErrorCode)),
        ("Result", "status", get_args(ResultStatus)),
        ("Actor", "kind", get_args(ActorKind)),
        ("SelectionShape", "type", get_args(ShapeType)),
    ],
)
def test_a_closed_set_a_reader_accepts_any_value_of_lists_its_known_values(
    model: str, field: str, known: tuple[str, ...]
) -> None:
    """A client still sees the values (the schema and the types list them) and may read others."""
    node = load_schema()["$defs"][model]["properties"][field]
    listed = [alt for alt in node["anyOf"] if "enum" in alt]
    assert [alt["enum"] for alt in listed] == [list(known)]
    assert {"type": "string"} in node["anyOf"]
    types = generator().TYPES_PATH.read_text(encoding="utf-8")
    declared = re.search(
        rf"export type {model} = .*?\n\t{field}\??: ([^;]+);", types, re.DOTALL
    )
    assert declared is not None
    parts = declared.group(1).split(" | ")
    assert parts == [json.dumps(value) for value in known] + [
        "(string & Record<never, never>)"
    ]

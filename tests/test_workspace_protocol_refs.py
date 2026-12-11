"""The reference parser against the vectors shared with the TypeScript parser.

``tests/fixtures/workspace-protocol/refs.json`` is read by this file and by
``apps/desktop/tests/workspace-protocol.spec.ts``; a case added there is tested in both.
"""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from isd_workspace_protocol import (
    ParsedRef,
    RefError,
    ResourceRef,
    Segment,
    canonical_ref,
    format_ref,
    format_revision,
    parse_ref,
    parse_revision,
)

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parent / "fixtures/workspace-protocol/refs.json").read_text(
        encoding="utf-8"
    )
)


def parts(vector: dict[str, Any]) -> ParsedRef:
    return ParsedRef(
        vector["project"],
        tuple(Segment(kind, value) for kind, value in vector["path"]),
        vector["version"],
    )


def named(cases: list[dict[str, Any]]) -> list[Any]:
    return [pytest.param(case, id=case["name"]) for case in cases]


@pytest.mark.parametrize("vector", named(VECTORS["valid"]))
def test_a_valid_reference_is_taken_apart_and_written_canonically(
    vector: dict[str, Any],
) -> None:
    parsed = parse_ref(vector["input"])
    assert parsed == parts(vector)
    assert format_ref(parsed) == vector["canonical"]
    assert canonical_ref(vector["input"]) == vector["canonical"]
    # The canonical spelling is a fixed point: it parses to the same parts.
    assert parse_ref(vector["canonical"]) == parsed
    assert str(parsed) == vector["canonical"]


@pytest.mark.parametrize("vector", named(VECTORS["invalid"]))
def test_an_invalid_reference_is_refused_for_its_reason(vector: dict[str, Any]) -> None:
    with pytest.raises(RefError) as refused:
        parse_ref(vector["input"])
    assert refused.value.reason == vector["reason"]


@pytest.mark.parametrize("vector", named(VECTORS["format_invalid"]))
def test_parts_that_break_a_rule_are_not_written(vector: dict[str, Any]) -> None:
    with pytest.raises(RefError) as refused:
        format_ref(parts(vector))
    assert refused.value.reason == vector["reason"]


def test_the_vectors_cover_every_reason_and_every_kind() -> None:
    reasons = {case["reason"] for case in VECTORS["invalid"]}
    assert reasons == {
        "bad_scheme",
        "bad_fragment",
        "bad_query",
        "bad_form",
        "bad_project",
        "bad_path",
        "unknown_kind",
        "bad_nesting",
        "bad_id",
        "bad_file_path",
        "bad_encoding",
        "bad_utf8",
        "bad_version",
    }
    kinds = {segment[0] for case in VECTORS["valid"] for segment in case["path"]}
    from isd_workspace_protocol import KINDS

    assert kinds == KINDS


@pytest.mark.parametrize(
    "text,revision", [(v["text"], v) for v in VECTORS["revisions"]["valid"]]
)
def test_a_revision_is_written_and_read_back(
    text: str, revision: dict[str, Any]
) -> None:
    assert parse_revision(text) == (revision["rev"], revision["lineage"])
    assert format_revision(revision["rev"], revision["lineage"]) == text


@pytest.mark.parametrize("text", VECTORS["revisions"]["invalid"])
def test_a_malformed_revision_is_refused(text: str) -> None:
    with pytest.raises(RefError):
        parse_revision(text)


def test_the_resource_ref_model_keeps_the_canonical_uri_and_the_label() -> None:
    ref = ResourceRef(
        uri="isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/file/a%2fb.csv/row/17",
        label="row 17",
    )
    assert ref.uri == "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/file/a%2Fb.csv/row/17"
    assert ref.label == "row 17"
    assert ref.parsed().path[0] == Segment("file", "a/b.csv")
    assert ResourceRef.model_validate({"uri": "isd:model/x"}).label is None
    assert ref.model_dump(mode="json") == {"uri": ref.uri, "label": "row 17"}


def test_the_resource_ref_model_refuses_an_invalid_uri_and_says_why() -> None:
    with pytest.raises(ValidationError, match="bad_file_path"):
        ResourceRef(uri="isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/file/..")


def test_the_parser_does_not_remove_dot_segments_or_decode_them_into_structure() -> (
    None
):
    # A WHATWG URL parser turns .../record/%2E%2E/region/1-2 into .../region/1-2.
    parsed = parse_ref(
        "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/dataset/7/record/%2E%2E/region/1-2"
    )
    assert [s.kind for s in parsed.path] == ["dataset", "record", "region"]
    assert parsed.path[1].id == ".."
    assert parsed.kind == "region"


def test_a_pinned_reference_can_be_unpinned_and_pinned_again() -> None:
    ref = parse_ref(
        "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/artifact/31?v=r40.k7m2q9xd"
    )
    assert (
        str(ref.unpinned()) == "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/artifact/31"
    )
    assert ref.unpinned().pinned("r41.k7m2q9xd").version == "r41.k7m2q9xd"
    with pytest.raises(RefError):
        format_ref(ref.pinned("absent"))

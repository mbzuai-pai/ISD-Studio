"""The reference parser against the vectors shared with the TypeScript parser.

``tests/fixtures/workspace-protocol/refs.json`` is read by this file and by
``apps/desktop/tests/workspace-protocol.spec.ts``; a case added there is tested in both.

Each vector has two outcomes. *Created*: the full grammar (``parse_ref``, ``Target``).
*Read*: spelling only (``read_ref``, ``ResourceRef``). A valid reference reads as itself.
An invalid one is read as its ``read`` says, and as its ``reason`` when it has none:
refused with that reason, or refused with another reason (a string), or accepted and
unknown (an object with the parts).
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
    Target,
    canonical_ref,
    format_ref,
    format_revision,
    parse_ref,
    parse_revision,
    read_ref,
)

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parent / "fixtures/workspace-protocol/refs.json").read_text(
        encoding="utf-8"
    )
)


def parts(vector: dict[str, Any], unknown: bool = False) -> ParsedRef:
    return ParsedRef(
        vector["project"],
        tuple(Segment(kind, value) for kind, value in vector["path"]),
        vector["version"],
        unknown,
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


@pytest.mark.parametrize("vector", named(VECTORS["valid"]))
def test_a_valid_reference_reads_as_itself_and_is_understood(
    vector: dict[str, Any],
) -> None:
    assert read_ref(vector["input"]) == parts(vector)
    assert not read_ref(vector["input"]).unknown
    assert ResourceRef(uri=vector["input"]).uri == vector["canonical"]
    assert Target(uri=vector["input"]).uri == vector["canonical"]


@pytest.mark.parametrize("vector", named(VECTORS["invalid"]))
def test_an_invalid_reference_is_refused_for_its_reason(vector: dict[str, Any]) -> None:
    with pytest.raises(RefError) as refused:
        parse_ref(vector["input"])
    assert refused.value.reason == vector["reason"]
    with pytest.raises(ValidationError, match=vector["reason"]):
        Target(uri=vector["input"])  # a reference being created is checked in full


@pytest.mark.parametrize("vector", named(VECTORS["invalid"]))
def test_a_reference_the_grammar_refuses_is_read_as_its_vector_says(
    vector: dict[str, Any],
) -> None:
    outcome = vector.get("read", vector["reason"])
    if isinstance(outcome, dict):
        parsed = read_ref(vector["input"])
        assert parsed == parts(outcome, unknown=True)
        model = ResourceRef(uri=vector["input"])
        assert model.uri == vector["input"]  # kept as written, never rewritten
        assert model.parsed() == parsed and model.parsed().unknown
        # Its parts may pass the grammar, and re-spelled they would name another
        # reference (a residue whose colon was escaped): it is never written again.
        for write in (format_ref, str):
            with pytest.raises(RefError) as unwritable:
                write(parsed)
            assert unwritable.value.reason == "unknown"
    else:
        with pytest.raises(RefError) as refused:
            read_ref(vector["input"])
        assert refused.value.reason == outcome
        with pytest.raises(ValidationError, match=outcome):
            ResourceRef(uri=vector["input"])


@pytest.mark.parametrize("vector", named(VECTORS["format_invalid"]))
def test_parts_that_break_a_rule_are_not_written(vector: dict[str, Any]) -> None:
    with pytest.raises(RefError) as refused:
        format_ref(parts(vector))
    assert refused.value.reason == vector["reason"]


def test_the_vectors_cover_every_way_a_read_ends() -> None:
    reads = [case.get("read") for case in VECTORS["invalid"]]
    assert any(r is None for r in reads)  # refused for the same reason
    assert any(isinstance(r, str) for r in reads)  # refused for another
    assert any(isinstance(r, dict) for r in reads)  # accepted, unknown
    accepted = [r for r in reads if isinstance(r, dict)]
    # A reader gets through what a later issue may add: a kind, a nesting, a version form.
    kinds = {segment[0] for r in accepted for segment in r["path"]}
    assert {"cell", "widget"} <= kinds
    assert any(r["version"] and r["version"].startswith("blake3:") for r in accepted)
    assert any(
        r["path"] and r["path"][-1][0] == "row" and r["path"][-2][0] == "dataset"
        for r in accepted
    )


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
    # A reference the reader understands is stored in canonical spelling.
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

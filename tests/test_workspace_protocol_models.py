"""The protocol's models: ADR 0003's examples, and v1's shapes against what v1 returns."""

import json
import time
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from isd_studio import workspace
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_studio.paths import data_directory
from isd_workspace_protocol import (
    ERROR_HTTP_STATUS,
    Actor,
    Command,
    CommandError,
    DatasetRecord,
    ErrorCode,
    Job,
    ProjectDetail,
    RefError,
    ResourceRef,
    Result,
    Revision,
    Target,
    WorkspaceState,
    WorkspaceView,
    parse_ref,
)

PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
SHA = "sha256:" + "9c0d3e5f7a1b2c4d6e8f0a1b3c5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d"
ULID = "01JF3Z8Y9QH7K2M4N6P8R0S2T4"
ISD = f"isd://{PROJECT}"

LOCAL = Actor(kind="local")


def test_a_command_is_the_adr_example() -> None:
    body = {
        "protocol": 1,
        "id": ULID,
        "op": "artifacts.register",
        "targets": [{"uri": f"{ISD}/file/figures%2Ffig2.svg?v={SHA}"}],
        "base_rev": 41,
        "args": {"label": "Figure-2", "open": True},
    }
    command = Command.model_validate(body)
    assert command.targets[0].parsed().path[0].id == "figures/fig2.svg"
    assert command.model_dump(mode="json", exclude_none=True) == body
    # A retry resends the identical body, so the round trip must not change it.
    assert Command.model_validate_json(command.model_dump_json()) == command


@pytest.mark.parametrize(
    "change",
    [
        {"protocol": 2},
        {"id": ULID.lower()},
        {"op": "register"},
        {"op": "Artifacts.Register"},
        {"base_rev": -1},
        {"targets": [{"uri": f"{ISD}/file/.."}]},
        {"targets": [{"uri": f"{ISD}/file/a.svg", "v": "absent"}]},
        {"surprise": True},
    ],
)
def test_a_command_the_service_cannot_read_is_refused(change: dict[str, Any]) -> None:
    body = {"protocol": 1, "id": ULID, "op": "artifacts.register", **change}
    with pytest.raises(ValidationError):
        Command.model_validate(body)


def test_a_command_needs_only_its_protocol_id_and_operation() -> None:
    command = Command.model_validate({"protocol": 1, "id": ULID, "op": "workspace.get"})
    assert command.targets == [] and command.base_rev is None and command.args == {}


def test_a_result_is_the_adr_example_and_ignores_fields_it_does_not_know() -> None:
    body = {
        "command": ULID,
        "status": "applied",
        "rev": 42,
        "refs": [{"uri": f"{ISD}/artifact/31?v={SHA}", "label": "Figure-2"}],
        "error": None,
        "added_by_a_newer_service": [1, 2],
    }
    result = Result.model_validate(body)
    assert result.protocol == 1 and result.replayed is False
    assert result.refs[0].label == "Figure-2"
    assert "added_by_a_newer_service" not in result.model_dump()


def test_a_rejection_carries_an_error_and_nothing_else_does() -> None:
    error = {"code": "stale", "message": "artifact 31 changed", "current": {"rev": 43}}
    rejected = Result.model_validate(
        {"command": ULID, "status": "rejected", "rev": None, "refs": [], "error": error}
    )
    assert rejected.error is not None and rejected.error.code == "stale"
    with pytest.raises(ValidationError, match="exactly when it is rejected"):
        Result.model_validate(
            {
                "command": ULID,
                "status": "rejected",
                "rev": None,
                "refs": [],
                "error": None,
            }
        )
    with pytest.raises(ValidationError, match="exactly when it is rejected"):
        Result.model_validate(
            {"command": ULID, "status": "applied", "rev": 1, "refs": [], "error": error}
        )
    with pytest.raises(ValidationError):
        Result.model_validate(
            {"command": ULID, "status": "pending_approval", "rev": None, "refs": [],
             "error": {"code": "mistaken", "message": ""}}
        )  # fmt: skip


def test_every_error_code_has_an_http_status_or_is_stream_only() -> None:
    codes = set(get_args(ErrorCode))
    assert set(ERROR_HTTP_STATUS) == codes
    assert {c for c, status in ERROR_HTTP_STATUS.items() if status is None} == {
        "expired"
    }
    assert ERROR_HTTP_STATUS["stale"] == ERROR_HTTP_STATUS["not_owner"] == 409


def state_body() -> dict[str, Any]:
    return {
        "lineage": "0a1b2c3d",
        "state_rev": 17,
        "rev": 42,
        "focus": {"uri": f"{ISD}/artifact/31"},
        "open": [
            {"ref": {"uri": f"{ISD}/artifact/31"}, "viewer": "figure"},
            {
                "ref": {"uri": f"{ISD}/dataset/7"},
                "viewer": "table",
                "opened_by": {"kind": "agent", "session": "s-1"},
                "visited": False,
            },
        ],
        "follow_agent": None,
        "follow_paused": False,
        "selection": {
            "id": "current",
            "source": {"uri": f"{ISD}/artifact/33?v={SHA}"},
            "items": [{"uri": f"{ISD}/dataset/7/record/RNA-001/region/35-52"}],
            "shape": None,
            "summary": "18 nt of RNA-001 (35–52)",
        },
        "marks": [
            {
                "id": ULID,
                "source": {"uri": f"{ISD}/artifact/33"},
                "items": [{"uri": f"{ISD}/dataset/7/record/RNA-002/region/1-3"}],
                "summary": "3 outliers",
                "actor": {"kind": "agent", "session": "s-1"},
            }
        ],
    }


def test_the_workspace_state_is_the_adr_example() -> None:
    state = WorkspaceState.model_validate(state_body())
    assert state.open[1].opened_by == Actor(kind="agent", session="s-1")
    assert state.open[0].opened_by is None
    assert state.selection is not None and state.selection.shape is None
    assert state.model_dump(mode="json", exclude_none=True)["marks"][0]["id"] == ULID
    # A selection that cannot list its items has a shape, in data coordinates.
    body = state_body()
    body["selection"]["shape"] = {
        "type": "rect",
        "axes": ["x", "y"],
        "coords": [0, 1.5, 4, 9],
    }
    shaped = WorkspaceState.model_validate(body)
    assert shaped.selection is not None and shaped.selection.shape is not None
    assert shaped.selection.shape.coords == [0, 1.5, 4, 9]
    assert [type(c) for c in shaped.selection.shape.coords] == [int, float, int, int]


@pytest.mark.parametrize(
    "actor",
    [
        {"kind": "agent"},
        {"kind": "person", "session": "s-1"},
        {"kind": "studio", "session": "s-1"},
    ],
)
def test_a_known_actor_has_a_session_exactly_when_it_is_an_agent(
    actor: dict[str, str],
) -> None:
    with pytest.raises(ValidationError):
        Actor.model_validate(actor)
    assert Actor.model_validate({"kind": "studio"}).session is None


def test_an_actor_of_a_kind_a_newer_studio_added_is_read_as_it_is() -> None:
    assert Actor.model_validate({"kind": "robot"}) == Actor(kind="robot")
    assert Actor.model_validate({"kind": "robot", "session": "r-1"}).session == "r-1"


def test_a_selection_id_is_current_or_a_ulid() -> None:
    body = state_body()
    body["selection"]["id"] = ULID
    assert WorkspaceState.model_validate(body).selection is not None
    body["selection"]["id"] = "latest"
    with pytest.raises(ValidationError):
        WorkspaceState.model_validate(body)


def test_the_workspace_view_pins_the_project_revision() -> None:
    view = WorkspaceView.model_validate(
        {
            "revision": {"uri": f"{ISD}/?v=r42.k7m2q9xd"},
            "state_rev": 17,
            "focus": {"uri": f"{ISD}/artifact/31?v={SHA}"},
            "open": [],
        }
    )
    assert view.revision.uri == f"{ISD}/?v=r42.k7m2q9xd"
    for uri in (f"{ISD}/", f"{ISD}/dataset/7", "isd:model/x"):
        with pytest.raises(ValidationError, match="pinned at"):
            WorkspaceView.model_validate(
                {"revision": {"uri": uri}, "state_rev": 1, "focus": None, "open": []}
            )


def test_a_revision_names_its_log() -> None:
    revision = Revision.model_validate(
        {
            "rev": 42,
            "lineage": "k7m2q9xd",
            "time": "2026-12-11T10:00:00Z",
            "actor": {"kind": "person"},
            "command": ULID,
            "op": "artifacts.register",
            "refs": [{"uri": f"{ISD}/artifact/31?v={SHA}"}],
            "more": 0,
        }
    )
    assert revision.version == "r42.k7m2q9xd"
    assert revision.observed_actor is None
    assert revision.model_dump(mode="json")["time"] == "2026-12-11T10:00:00Z"
    with pytest.raises(ValidationError):  # a time without a zone names no instant
        Revision.model_validate(
            {**revision.model_dump(mode="json"), "time": "2026-12-11T10:00:00"}
        )
    with pytest.raises(ValidationError):
        Revision.model_validate(
            {**revision.model_dump(mode="json"), "lineage": "K7M2Q9XD"}
        )


def test_v1_shapes_accept_what_v1_returns(tmp_path: Path) -> None:
    created = workspace.create_project("Shapes", actor=LOCAL)
    project_id = created["id"]
    assert isinstance(project_id, int)
    dataset = workspace.import_dataset(
        project_id,
        filename="seqs.csv",
        text="id,sequence,target,group\nrna-1,ACGU,0.5,g1\nrna-2,GGCC,,\n",
        target_column="target",
        group_column="group",
        actor=LOCAL,
    )
    dataset_id = dataset["id"]
    assert isinstance(dataset_id, int)
    output = tmp_path / "scores.json"
    output.write_text("{}", encoding="utf-8")
    workspace.save_experiment(
        project_id, dataset_id, "Run", [("Scores", "file", output)], actor=LOCAL
    )

    detail = ProjectDetail.model_validate(workspace.project(project_id))
    assert detail.experiments[0].dataset_id == dataset_id
    assert detail.experiments[0].artifacts[0].kind == "file"
    assert detail.datasets[0].record_count == 2
    assert detail.model_dump() == workspace.project(project_id)

    records = [
        DatasetRecord.model_validate(r)
        for r in workspace.records(project_id, dataset_id)
    ]
    assert [r.target for r in records] == ["0.5", None]  # text, never a number
    assert records[1].group is None and records[1].split is None


def test_the_job_shape_accepts_a_job_record() -> None:
    def work(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
        context.progress(0.5, "Half")
        return {"answer": params["n"]}

    jobs = Jobs(data_directory() / "jobs.sqlite3", {"work": work})
    try:
        queued = jobs.submit("work", {"n": 3}, "cpu", 9)
        job_id = queued["id"]
        assert isinstance(job_id, int)
        Job.model_validate(queued)
        deadline = time.monotonic() + 8
        while jobs.get(job_id)["status"] != "succeeded":
            assert time.monotonic() < deadline
            time.sleep(0.02)
        done = jobs.get(job_id)
        job = Job.model_validate(done)
        assert job.result == {"answer": 3} and job.project_id == 9 and job.progress == 1
        assert json.loads(job.model_dump_json()) == done
    finally:
        jobs.close()


# --- Readers accept what a newer Studio may write ---------------------------------------
#
# ADR 0003 (sections 1 and 7): changes within a protocol version only add, and `invalid`
# applies only to spelling and to checks made when a reference is created. So every model
# that reads data accepts a kind, a nesting, a version form, an error code, a status, an
# actor kind and a selection shape that it does not know, and the rest of the message
# is read as usual.

LATER_REFS = {
    "kind": f"{ISD}/artifact/1/cell/2-3",
    "nesting": f"{ISD}/dataset/7/row/3",
    "version form": f"{ISD}/artifact/31?v=blake3:9c0d3e5f",
    "root kind": "isd:notebook/4",
}


def later_state() -> dict[str, Any]:
    body = state_body()
    body["focus"] = {"uri": LATER_REFS["kind"], "label": "cell B2"}
    body["open"].append({"ref": {"uri": LATER_REFS["nesting"]}, "viewer": "table"})
    body["open"].append(
        {
            "ref": {"uri": LATER_REFS["root kind"]},
            "viewer": "notebook",
            "opened_by": {"kind": "robot", "session": "r-1"},
        }
    )
    body["selection"]["items"].append({"uri": LATER_REFS["version form"]})
    body["selection"]["shape"] = {"type": "polygon3d", "vertices": [[0, 0, 0]]}
    body["marks"][0]["items"].append({"uri": LATER_REFS["kind"]})
    body["marks"][0]["actor"] = {"kind": "robot"}
    body["something_new"] = {"a": 1}
    return body


def test_a_state_a_newer_studio_wrote_is_read_with_each_unknown_part_marked() -> None:
    state = WorkspaceState.model_validate(later_state())
    # What this reader does not know is kept as written and can be told apart ...
    assert state.focus is not None and state.focus.uri == LATER_REFS["kind"]
    assert state.focus.label == "cell B2" and state.focus.parsed().unknown
    assert [t.ref.parsed().unknown for t in state.open] == [False, False, True, True]
    assert state.open[1].ref.uri == f"{ISD}/dataset/7"
    assert state.open[2].ref.uri == LATER_REFS["nesting"]
    assert state.open[3].ref.uri == LATER_REFS["root kind"]
    assert state.open[3].opened_by == Actor(kind="robot", session="r-1")
    assert state.selection is not None
    assert state.selection.items[-1].uri == LATER_REFS["version form"]
    assert state.selection.items[-1].parsed().unknown
    assert state.selection.shape is None  # an unknown shape is no shape
    assert state.marks[0].items[-1].uri == LATER_REFS["kind"]
    assert state.marks[0].actor.kind == "robot"
    # ... and the rest of the message is intact.
    assert (state.state_rev, state.rev, state.follow_paused) == (17, 42, False)
    assert state.open[0].ref.uri == f"{ISD}/artifact/31"
    assert state.selection.id == "current" and state.selection.summary.startswith(
        "18 nt"
    )
    assert state.selection.items[0].parsed().unknown is False
    assert state.marks[0].id == ULID and state.marks[0].summary == "3 outliers"
    # A reader that writes the state back does not rewrite what it did not understand.
    written = state.model_dump(mode="json")
    assert written["open"][2]["ref"]["uri"] == LATER_REFS["nesting"]


def test_a_view_with_a_tab_it_does_not_know_is_read_but_its_revision_is_not_loose() -> (
    None
):
    body = {
        "revision": {"uri": f"{ISD}/?v=r42.k7m2q9xd"},
        "state_rev": 17,
        "focus": {"uri": LATER_REFS["kind"]},
        "open": [{"ref": {"uri": LATER_REFS["nesting"]}, "viewer": "table"}],
    }
    view = WorkspaceView.model_validate(body)
    assert view.open[0].ref.parsed().unknown and view.focus is not None
    # The project revision is what the view names; a form this reader cannot read is not it.
    body["revision"] = {"uri": f"{ISD}/?v=blake3:9c0d3e5f"}
    with pytest.raises(ValidationError, match="bad_version|pinned at"):
        WorkspaceView.model_validate(body)


@pytest.mark.parametrize(
    "result",
    [
        {"status": "queued", "rev": None, "error": None},
        {"status": "queued", "rev": None, "error": {"code": "later", "message": "x"}},
        {"status": "rejected", "rev": None, "error": {"code": "quota", "message": "x"}},
        {"status": "applied", "rev": 43, "error": None},
    ],
)
def test_a_result_with_a_status_or_code_a_newer_studio_added_is_read(
    result: dict[str, Any],
) -> None:
    body = {
        "command": ULID,
        "refs": [{"uri": LATER_REFS["kind"]}, {"uri": f"{ISD}/artifact/31?v={SHA}"}],
        **result,
    }
    read = Result.model_validate(body)
    assert read.status == result["status"] and read.rev == result["rev"]
    assert read.refs[0].uri == LATER_REFS["kind"] and read.refs[0].parsed().unknown
    assert read.refs[1].uri == f"{ISD}/artifact/31?v={SHA}"
    if result["error"] is not None:
        assert read.error is not None and read.error.code == result["error"]["code"]
    # A rejection stays a rejection whatever its code, and a known status keeps its rule.
    assert (read.status == "rejected") <= (read.error is not None)


def test_an_unknown_error_code_is_still_a_rejection() -> None:
    error = CommandError.model_validate({"code": "quota", "message": "full"})
    assert error.code == "quota" and ERROR_HTTP_STATUS.get(error.code) is None
    with pytest.raises(ValidationError, match="exactly when it is rejected"):
        Result.model_validate(
            {"command": ULID, "status": "rejected", "rev": None, "refs": [],
             "error": None}
        )  # fmt: skip


def test_a_revision_with_an_actor_and_a_reference_it_does_not_know_is_read() -> None:
    revision = Revision.model_validate(
        {
            "rev": 43,
            "lineage": "k7m2q9xd",
            "time": "2026-12-11T10:00:00Z",
            "actor": {"kind": "robot"},
            "command": None,
            "op": "cells.edit",
            "refs": [{"uri": LATER_REFS["kind"]}, {"uri": f"{ISD}/artifact/31"}],
            "more": 2,
            "observed_actor": {"kind": "robot", "session": "r-1"},
        }
    )
    assert revision.actor.kind == "robot" and revision.more == 2
    assert (
        revision.refs[0].uri == LATER_REFS["kind"]
        and revision.version == "r43.k7m2q9xd"
    )


def test_a_reference_is_never_looser_about_a_place_outside_the_project() -> None:
    for uri in (
        f"{ISD}/file/..%2F..%2Fx",
        f"{ISD}/file/C%3A%2Fx",
        f"{ISD}/file/a%5Cb",
        f"{ISD}/cell/9/file/..%2Fx",
        f"{ISD}/file/a%00b",
    ):
        with pytest.raises(ValidationError, match="bad_file_path"):
            ResourceRef(uri=uri)
        with pytest.raises(ValidationError, match="bad_file_path"):
            WorkspaceState.model_validate({**state_body(), "focus": {"uri": uri}})
    for uri in (f"{ISD}/cell/a%00b", f"{ISD}/dataset/7/record/a%00b"):
        with pytest.raises(ValidationError, match="bad_id"):
            ResourceRef(uri=uri)


@pytest.mark.parametrize("uri", sorted(LATER_REFS.values()))
def test_a_reference_being_created_is_checked_in_full(uri: str) -> None:
    # Where a reference is created it is the full grammar: a reader's leniency stops there.
    with pytest.raises(RefError):
        parse_ref(uri)
    with pytest.raises(ValidationError):
        Target(uri=uri)
    body = {
        "protocol": 1,
        "id": ULID,
        "op": "artifacts.register",
        "targets": [{"uri": uri}],
    }
    with pytest.raises(ValidationError):
        Command.model_validate(body)
    # The same text is accepted by a reader.
    assert ResourceRef(uri=uri).uri == uri


def test_a_command_stays_strict_in_every_part() -> None:
    ok = {"protocol": 1, "id": ULID, "op": "artifacts.register"}
    Command.model_validate(ok)
    for change in (
        {"protocol": 2},
        {"protocol": "1"},
        {"op": "later"},
        {"targets": [{"uri": f"{ISD}/artifact/31", "later": 1}]},
        {"targets": [{"uri": f"{ISD}/cell/9"}]},
        {"later": 1},
    ):
        with pytest.raises(ValidationError):
            Command.model_validate({**ok, **change})

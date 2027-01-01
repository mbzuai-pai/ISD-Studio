"""The workspace: what version 1.0's routes, jobs and reports call (ADR 0003, section 2).

Eight functions, with version 1.0's names, return values and errors. They answer from
version 1.0's database (``v1.py``), until a service that previews the workspace hands over
the projects it holds (:func:`use_projects`); from then on they answer from those
(``content.py``), where a project is a folder and the first use of one of version 1.0's
migrates it (``migrate.py``). Nothing here reads the environment: the service decides once,
when it starts (``isd_studio.preview``). The three functions that write also take
``actor``, who asked, which has no default: a route passes the request's, and a job passes
``studio``. Version 1.0's database records none.

Version 2.0's modules are imported by name and not from here, so that importing this package
pulls in nothing that version 1.0's routes did not need: ``content`` (which needs pydantic
through the protocol package) is imported when projects are handed over.
"""

import threading
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING

from isd_studio.workspace import v1
from isd_studio.workspace.v1 import NotFound, Record

if TYPE_CHECKING:
    from isd_studio.workspace.content import Content
    from isd_studio.workspace.projects import Projects
    from isd_workspace_protocol import Actor

__all__ = [
    "NotFound",
    "Record",
    "artifact",
    "create_project",
    "dataset_source",
    "import_dataset",
    "list_projects",
    "probe_bytes",
    "project",
    "records",
    "save_experiment",
    "shutdown",
    "start",
    "use_projects",
]

_lock = threading.Lock()
_served: "Content | None" = None
_over = False  # the projects that were handed over are closed, and nothing has started


def use_projects(projects: "Projects") -> None:
    """Answer from ``projects`` from now on: what a service that previews the workspace
    hands over, and shares with its project routes."""
    global _served, _over
    from isd_studio.workspace.content import Content

    with _lock:
        _served, _over = Content(projects), False


def start() -> None:
    """A service starts: version 1.0's database answers, until :func:`use_projects`."""
    global _served, _over
    with _lock:
        _served, _over = None, False


def shutdown(until: float | None = None) -> None:
    """The service stops: close every project that was handed over, for good, waiting for
    them until ``until`` (``time.monotonic``) at the latest.

    From here on every function is refused (``studio_closing``). It is not answered from
    version 1.0's database instead: a job that is still on a thread would write there what
    belongs in a project. Where no projects were handed over, nothing is done."""
    global _served, _over
    with _lock:
        served, _served = _served, None
        if served is not None:
            _over = True
    if served is not None:
        served.shutdown(until)  # one that a thread holds already opens nothing either


def _projects() -> "Content | None":
    """What answers: the projects handed over, or None for version 1.0's database."""
    with _lock:
        if _over:
            from isd_studio.workspace.projects import ProjectError

            raise ProjectError("studio_closing")
        return _served


def list_projects() -> list[dict[str, object]]:
    served = _projects()
    return v1.list_projects() if served is None else served.list_projects()


def create_project(name: str, *, actor: "Actor") -> dict[str, object]:
    served = _projects()
    if served is None:
        return v1.create_project(name)
    return served.create_project(name, actor=actor)


def project(project_id: int) -> dict[str, object]:
    served = _projects()
    return v1.project(project_id) if served is None else served.project(project_id)


def import_dataset(
    project_id: int,
    *,
    actor: "Actor",
    path: Path | None = None,
    filename: str | None = None,
    text: str | None = None,
    id_column: str = "id",
    sequence_column: str = "sequence",
    target_column: str | None = None,
    group_column: str | None = None,
    split_column: str | None = None,
) -> dict[str, object]:
    served = _projects()
    if served is None:
        return v1.import_dataset(
            project_id,
            path=path,
            filename=filename,
            text=text,
            id_column=id_column,
            sequence_column=sequence_column,
            target_column=target_column,
            group_column=group_column,
            split_column=split_column,
        )
    return served.import_dataset(
        project_id,
        actor=actor,
        path=path,
        filename=filename,
        text=text,
        id_column=id_column,
        sequence_column=sequence_column,
        target_column=target_column,
        group_column=group_column,
        split_column=split_column,
    )


def records(
    project_id: int, dataset_id: int, *, limit: int | None = None, offset: int = 0
) -> list[Record]:
    served = _projects()
    answers = v1 if served is None else served
    return answers.records(project_id, dataset_id, limit=limit, offset=offset)


def save_experiment(
    project_id: int,
    dataset_id: int,
    name: str,
    artifacts: Sequence[tuple[str, str, Path]],
    *,
    actor: "Actor",
) -> tuple[int, list[int]]:
    """Link an experiment and its (name, kind, local path) outputs in one transaction.

    A job handler passes the ``studio`` actor: it wrote the files itself
    (``content.py``)."""
    served = _projects()
    if served is None:
        return v1.save_experiment(project_id, dataset_id, name, artifacts)
    return served.save_experiment(project_id, dataset_id, name, artifacts, actor=actor)


def artifact(project_id: int, artifact_id: int) -> dict[str, object]:
    served = _projects()
    answers = v1 if served is None else served
    return answers.artifact(project_id, artifact_id)


def probe_bytes(project_id: int, artifact_id: int) -> bytes | None:
    """The file of a probe of a project in a folder, read with that project's guards
    (``probe_files.py``); None where version 1.0's database answers, whose files are read
    as they were."""
    served = _projects()
    return None if served is None else served.probe_bytes(project_id, artifact_id)


def dataset_source(project_id: int, dataset_id: int) -> dict[str, object]:
    """Identify the local input that produced the stored snapshot."""
    served = _projects()
    answers = v1 if served is None else served
    return answers.dataset_source(project_id, dataset_id)

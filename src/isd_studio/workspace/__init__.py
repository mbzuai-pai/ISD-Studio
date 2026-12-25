"""The workspace: v1.0's projects and datasets, and the project folders of v2.0.

The names below are v1.0's module, re-exported so that ``from isd_studio import
workspace`` and ``from isd_studio.workspace import Record`` work as before (ADR 0003,
section 7). The v2.0 modules (``durable``, ``installation``, ``registry``, ``projectfile``,
``lock``, ``store``, ``hazard``, ``projects``) are imported by name and not from here, so
that importing this package pulls in nothing the v1 routes did not need.
"""

from isd_studio.workspace.v1 import (
    NotFound,
    Record,
    artifact,
    create_project,
    dataset_source,
    import_dataset,
    list_projects,
    project,
    records,
    save_experiment,
)

__all__ = [
    "NotFound",
    "Record",
    "artifact",
    "create_project",
    "dataset_source",
    "import_dataset",
    "list_projects",
    "project",
    "records",
    "save_experiment",
]

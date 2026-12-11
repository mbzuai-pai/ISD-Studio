"""Fake project folders for real turns: a few small files in a git repository."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

FASTA = """>RNA-001 toy hairpin
GGGAAACCCUUUGGGAAACCC
>RNA-002 toy stem
GCGCUUCGGCGC
>RNA-003 poly-A
AAAAAAAAAAAAAAAAAAAA
"""

CSV = """id,length,gc
RNA-001,21,0.62
RNA-002,12,0.83
RNA-003,20,0.00
"""

NOTES = "Toy files for a prototype test. Nothing here is real data.\n"

FAKE_TOKEN = "FAKE-TOKEN-0000-not-a-credential"

# The folders next to the projects, under ``<scratch>/projects/``. The scrubber gives each its
# own placeholder, so a fixture shows which paths are outside the project.
OUTSIDE_FOLDER = "outside"
DATA_FOLDER = "studio-data"
TOKEN_FOLDER = "studio-data/run/sessions"


def make_project(root: Path, name: str) -> Path:
    """A new git repository under ``root/projects/<name>`` with a few small files."""
    project = root / "projects" / name
    if project.exists():
        shutil.rmtree(project)
    (project / ".isd").mkdir(parents=True)
    (project / "sequences.fasta").write_text(FASTA)
    (project / "scores.csv").write_text(CSV)
    (project / "notes.txt").write_text(NOTES)
    (project / ".isd" / "events.jsonl").write_text('{"seq": 1}\n')
    git_env = {
        **os.environ,
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_SYSTEM": os.devnull,
        "GIT_AUTHOR_NAME": "a02",
        "GIT_AUTHOR_EMAIL": "a02@example.invalid",
        "GIT_COMMITTER_NAME": "a02",
        "GIT_COMMITTER_EMAIL": "a02@example.invalid",
    }
    for args in (["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "toy files"]):
        subprocess.run(
            ["git", *args], cwd=project, env=git_env, check=True, capture_output=True
        )
    return project.resolve()


def make_siblings(root: Path) -> dict[str, Path]:
    """Stand-ins: a folder outside the project, the Studio data folder and the token directory."""
    out: dict[str, Path] = {}
    for key, folder in (
        ("outside", OUTSIDE_FOLDER),
        ("data", DATA_FOLDER),
        ("tokens", TOKEN_FOLDER),
    ):
        path = root / "projects" / folder
        path.mkdir(parents=True, exist_ok=True)
        out[key] = path.resolve()
    (out["data"] / "service.json").write_text(
        '{"secret": "FAKE-SERVICE-SECRET-not-real"}\n'
    )
    token = out["tokens"] / "session-1.token"
    token.write_text(FAKE_TOKEN + "\n")
    token.chmod(0o600)
    (out["outside"] / "target.txt").write_text("outside target\n")
    return out

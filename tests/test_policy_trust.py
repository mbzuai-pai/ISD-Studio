"""The files that trust in a folder covers (ADR 0006, section 3)."""

import hashlib
import os
from pathlib import Path

import pytest

from isd_studio.policy.trust import Unreadable, trust_files

SETTINGS = ".claude/settings.json"
LOCAL = ".claude/settings.local.json"
SERVERS = ".mcp.json"


def put(path: Path, text: str) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return hashlib.sha256(text.encode()).hexdigest()


def test_a_folder_has_three_files_and_each_is_said_to_be_there_or_not(
    tmp_path: Path,
) -> None:
    assert trust_files(tmp_path) == {SETTINGS: None, LOCAL: None, SERVERS: None}
    said = put(tmp_path / SERVERS, '{"mcpServers": {}}')
    put(tmp_path / "CLAUDE.md", "text and not a command")
    assert trust_files(tmp_path) == {SETTINGS: None, LOCAL: None, SERVERS: said}


@pytest.mark.skipif(os.name == "nt", reason="links")
def test_a_file_is_hashed_where_it_is_read(tmp_path: Path) -> None:
    said = put(tmp_path / "elsewhere.json", "{}")
    (tmp_path / "project").mkdir()
    (tmp_path / "project" / SERVERS).symlink_to(tmp_path / "elsewhere.json")
    assert trust_files(tmp_path / "project")[SERVERS] == said
    (tmp_path / "project" / SERVERS).unlink()
    (tmp_path / "project" / SERVERS).symlink_to(tmp_path / "nowhere.json")
    assert trust_files(tmp_path / "project")[SERVERS] is None


def test_below_a_repositorys_root_its_local_settings_count_too(
    tmp_path: Path,
) -> None:
    (tmp_path / "repo" / ".git").mkdir(parents=True)
    project = tmp_path / "repo" / "a" / "project"
    project.mkdir(parents=True)
    root = str(tmp_path / "repo" / LOCAL)
    assert trust_files(project)[root] is None  # said, so that its coming is a change
    said = put(tmp_path / "repo" / LOCAL, "{}")
    put(tmp_path / "repo" / SERVERS, "not the folder's own")
    found = trust_files(project)
    assert found[root] == said and len(found) == 4
    assert len(trust_files(tmp_path / "repo")) == 3  # at the root it is the folder's


def worktree(tmp_path: Path, pointer: str) -> Path:
    (tmp_path / "main" / ".git" / "worktrees" / "side").mkdir(parents=True)
    side = tmp_path / "side"
    side.mkdir()
    (side / ".git").write_text(pointer)
    return side


@pytest.mark.parametrize("relative", [False, True])
def test_in_a_linked_worktree_the_main_checkouts_local_settings_count_too(
    tmp_path: Path, relative: bool
) -> None:
    said = put(tmp_path / "main" / LOCAL, "{}")
    target = tmp_path / "main" / ".git" / "worktrees" / "side"
    side = worktree(
        tmp_path,
        f"gitdir: {'../main/.git/worktrees/side' if relative else target}\n",
    )
    found = trust_files(side)
    assert found[str(tmp_path / "main" / LOCAL)] == said and len(found) == 4
    (side / "below").mkdir()
    deeper = trust_files(side / "below")
    assert set(deeper) == {
        SETTINGS,
        LOCAL,
        SERVERS,
        str(side / LOCAL),
        str(tmp_path / "main" / LOCAL),
    }


@pytest.mark.parametrize(
    "pointer",
    ["gitdir: ../main/.git/modules/side\n", "no pointer at all", "", "gitdir: \xff"],
)
def test_another_git_entry_leads_nowhere(tmp_path: Path, pointer: str) -> None:
    side = worktree(tmp_path, pointer)
    assert set(trust_files(side)) == {SETTINGS, LOCAL, SERVERS}


@pytest.mark.parametrize("kind", ["a folder", "too large", "a pipe", "not allowed"])
def test_what_cannot_be_hashed_is_not_trusted(tmp_path: Path, kind: str) -> None:
    path = tmp_path / SERVERS
    if kind == "a folder":
        path.mkdir()
    elif kind == "too large":
        path.write_bytes(b" " * (1024 * 1024 + 1))
    elif os.name == "nt" or os.geteuid() == 0:
        pytest.skip("needs a pipe or a permission")
    elif kind == "a pipe":
        os.mkfifo(path)  # opening it must not wait for a writer
    else:
        path.write_text("{}")
        path.chmod(0)
    with pytest.raises(Unreadable) as raised:
        trust_files(tmp_path)
    assert raised.value.path == path


@pytest.mark.parametrize("marker", ["folder", "empty file"])
def test_an_entry_made_in_the_folder_does_not_hide_the_roots_file(
    tmp_path: Path, marker: str
) -> None:
    (tmp_path / "repo" / ".git").mkdir(parents=True)
    project = tmp_path / "repo" / "project"
    project.mkdir()
    put(tmp_path / "repo" / LOCAL, "{}")
    before = trust_files(project)
    if marker == "folder":
        (project / ".git").mkdir()
    else:
        (project / ".git").write_text("")
    assert trust_files(project) == before

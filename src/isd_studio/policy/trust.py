"""The files that trust in a project's folder covers, as they are now (ADR 0006, section 3).

Trust is for what the files say: with it Studio keeps a SHA-256 of each, or that it was
absent. Each is hashed where ``claude`` reads it, links followed. What an agent can write
here (the files, and the ``.git`` entry that says where a repository's root is) can only
make Studio ask again.
"""

import errno
import hashlib
import os
import stat
from pathlib import Path
from typing import Final

__all__ = ["Unreadable", "trust_files"]

_OWN: Final = (".claude/settings.json", ".claude/settings.local.json", ".mcp.json")
_LOCAL: Final = ".claude/settings.local.json"
_LIMIT: Final = 1024 * 1024
_POINTER_LIMIT: Final = 4096  # a ``.git`` file holds one line


class Unreadable(Exception):
    """A file that trust would cover and that cannot be hashed."""

    def __init__(self, path: Path) -> None:
        super().__init__(str(path))
        self.path = path


def trust_files(folder: Path) -> dict[str, str | None]:
    """The SHA-256 of each file that trust in ``folder`` covers, None where there is none.
    A file of the folder is named from it, another by its whole path. Raises
    :class:`Unreadable`."""
    found = {name: _hash(folder / name) for name in _OWN}
    for root in _roots_above(folder):
        path = root / _LOCAL
        found[str(path)] = _hash(path)
    return found


def _roots_above(folder: Path) -> list[Path]:
    """The roots whose local settings a session in ``folder`` may read besides its own:
    every folder above it that holds a ``.git`` entry, and the main checkout of each, or of
    the folder, that is a linked worktree. All of them and not the nearest, since a session
    can make an entry of that name in its own folder that git takes for no repository."""
    roots: list[Path] = []
    for root in (folder, *folder.parents):
        entry = root / ".git"
        try:
            status = os.stat(entry)
        except OSError:
            continue
        found = [root]
        if stat.S_ISREG(status.st_mode):
            main = _main_checkout(root, entry)
            if main is not None:
                found.append(main)
        roots += [one for one in found if one != folder and one not in roots]
    return roots


def _main_checkout(root: Path, pointer: Path) -> Path | None:
    """Where the ``.git`` file of a linked worktree at ``root`` leads; None for another
    kind of pointer, such as a submodule's."""
    try:
        content = _read(pointer, _POINTER_LIMIT)
    except Unreadable:
        return None
    if content is None:
        return None
    said = content.decode("utf-8", "replace").strip()
    if not said.startswith("gitdir: "):
        return None
    target = Path(os.path.normpath(root / said.removeprefix("gitdir: ")))
    if target.parent.name != "worktrees":
        return None
    return target.parent.parent.parent


def _hash(path: Path) -> str | None:
    content = _read(path, _LIMIT)
    return None if content is None else hashlib.sha256(content).hexdigest()


def _read(path: Path, limit: int) -> bytes | None:
    """The file's content; None where there is no file. Raises :class:`Unreadable` for
    what is not an ordinary file of at most ``limit`` bytes that can be read."""
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    try:
        descriptor = os.open(path, flags)  # a pipe is not waited for
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.ENOTDIR):
            return None
        raise Unreadable(path) from exc
    try:
        # looked at first: a stream cannot be made of a folder, and would leave it open
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise Unreadable(path)
        with os.fdopen(descriptor, "rb", closefd=False) as stream:
            content = stream.read(limit + 1)
    except OSError as exc:
        raise Unreadable(path) from exc
    finally:
        os.close(descriptor)
    if len(content) > limit:
        raise Unreadable(path)
    return content

"""Cloud-synced and network folders (ADR 0003, section 2)."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from isd_studio.workspace.hazard import (
    Hazard,
    Mount,
    detect,
    mount_table,
    network_mounts,
    parse_mount_output,
    parse_mountinfo,
    uses_network_journal,
)

LOCAL = [Mount("/", "ext4"), Mount("/boot", "vfat")]


def folder_in(tmp_path: Path, *names: str) -> Path:
    path = tmp_path.joinpath(*names)
    path.mkdir(parents=True)
    return path


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (("Dropbox", "lab"), "Dropbox"),
        (("Dropbox (Personal)", "lab"), "Dropbox"),
        (("dropbox", "lab"), "Dropbox"),
        (("OneDrive", "Documents", "lab"), "OneDrive"),
        (("OneDrive - University", "lab"), "OneDrive"),
        (("OneDrive-Personal", "lab"), "OneDrive"),
        (("iCloud Drive", "lab"), "iCloud Drive"),
        (("Library", "Mobile Documents", "com~apple~CloudDocs", "lab"), "iCloud Drive"),
        (
            (
                "Library",
                "CloudStorage",
                "GoogleDrive-me@example.org",
                "My Drive",
                "lab",
            ),
            "Google Drive",
        ),
        (("Google Drive", "lab"), "Google Drive"),
        (("Library", "CloudStorage", "Box-Box", "lab"), "Box"),
        (("Box Sync", "lab"), "Box"),
        (("pCloud Drive", "lab"), "pCloud"),
        (("iCloudDrive", "lab"), "iCloud Drive"),  # iCloud for Windows
        (("Nextcloud", "lab"), "Nextcloud"),
        # Every folder under CloudStorage is a File Provider client's, named for it.
        (
            ("Library", "CloudStorage", "ProtonDrive-me@example.org", "lab"),
            "ProtonDrive",
        ),
        (("Library", "CloudStorage", "SynologyDrive-nas", "lab"), "SynologyDrive"),
        (("Library", "CloudStorage", "OneDrive-Personal", "lab"), "OneDrive"),
        (("Library", "CloudStorage", "Dropbox", "lab"), "Dropbox"),
    ],
)
def test_a_folder_a_sync_client_names_is_cloud_synced(
    tmp_path: Path, names: tuple[str, ...], expected: str
) -> None:
    found = detect(
        folder_in(tmp_path, *names), mounts=LOCAL, environment={}, stop_at=tmp_path
    )
    assert found == [Hazard("cloud", expected)]
    warning = found[0].notice(tmp_path)
    assert warning.code == "synced" and warning.name == tmp_path.name
    assert expected in warning and "conflicted" in warning
    assert not uses_network_journal(found)


@pytest.mark.parametrize(
    "names",
    [
        ("projects", "lab"),
        ("dropbox-notes", "lab"),
        ("my-onedrive-notes",),
        ("boxes", "lab"),
        ("box", "lab"),  # a folder that is only named box is not Box
        ("projects", "box"),
        ("Library", "CloudStorage"),  # the folder itself holds no provider
        ("Library", "Documents", "lab"),
        ("Mobile Documents", "lab"),  # not under Library
    ],
)
def test_an_ordinary_folder_is_not_flagged(
    tmp_path: Path, names: tuple[str, ...]
) -> None:
    folder = folder_in(tmp_path, *names)
    assert detect(folder, mounts=LOCAL, environment={}, stop_at=tmp_path) == []


def test_a_marker_file_in_an_ancestor_says_the_folder_is_synced(tmp_path: Path) -> None:
    root = folder_in(tmp_path, "somewhere")
    (root / ".dropbox").write_text("")
    inner = folder_in(root, "deep", "lab")
    assert detect(inner, mounts=LOCAL, environment={}, stop_at=tmp_path) == [
        Hazard("cloud", "Dropbox")
    ]
    other = folder_in(tmp_path, "elsewhere", "lab")
    assert detect(other, mounts=LOCAL, environment={}, stop_at=tmp_path) == []


def test_the_marker_search_stops_where_it_is_told_and_goes_no_higher(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ceiling = folder_in(tmp_path, "ceiling")
    inner = folder_in(ceiling, "a", "lab")
    (tmp_path / ".dropbox").write_text("")  # above the ceiling: never looked at
    looked = []
    exists = Path.exists

    def watch(self: Path, **kwargs: bool) -> bool:
        looked.append(self)
        return exists(self, **kwargs)

    monkeypatch.setattr(Path, "exists", watch)
    assert detect(inner, mounts=LOCAL, environment={}, stop_at=ceiling) == []
    assert looked and all(ceiling in (p, *p.parents) for p in looked)
    assert detect(inner, mounts=LOCAL, environment={}) == [Hazard("cloud", "Dropbox")]


def test_a_sync_root_named_in_the_environment_counts(tmp_path: Path) -> None:
    root = folder_in(tmp_path, "work-sync")
    inner = folder_in(root, "lab")
    assert detect(
        inner, mounts=LOCAL, environment={"OneDrive": str(root)}, stop_at=tmp_path
    ) == [Hazard("cloud", "OneDrive")]
    assert (
        detect(
            inner,
            mounts=LOCAL,
            environment={"OneDrive": str(tmp_path / "other")},
            stop_at=tmp_path,
        )
        == []
    )


def test_a_link_into_a_synced_folder_is_found_by_where_it_leads(tmp_path: Path) -> None:
    real = folder_in(tmp_path, "Dropbox", "lab")
    link = tmp_path / "shortcut"
    link.symlink_to(real, target_is_directory=True)
    found = detect(link, mounts=LOCAL, environment={}, stop_at=tmp_path)
    assert found == [Hazard("cloud", "Dropbox")]


@pytest.mark.skipif(sys.platform == "win32", reason="mount tables are POSIX")
def test_a_folder_on_a_network_mount_is_flagged_by_the_longest_mount(
    tmp_path: Path,
) -> None:
    project = folder_in(tmp_path, "share", "deep", "lab")
    mounts = [
        Mount("/", "ext4"),
        Mount(str(tmp_path.resolve() / "share"), "nfs4"),
        Mount(str(tmp_path.resolve() / "share" / "deep"), "ext4"),  # local, inside
    ]
    assert detect(project, mounts=mounts, environment={}, stop_at=tmp_path) == []
    mounts[2] = Mount(str(tmp_path.resolve() / "share" / "deep"), "cifs")
    found = detect(project, mounts=mounts, environment={}, stop_at=tmp_path)
    assert found == [Hazard("network", "cifs")] and uses_network_journal(found)
    assert found[0].notice(project).code == "network"
    assert "one computer at a time" in found[0].notice(project)
    local = folder_in(tmp_path, "local")
    assert detect(local, mounts=mounts, environment={}, stop_at=tmp_path) == []


@pytest.mark.skipif(sys.platform == "win32", reason="mount tables are POSIX")
def test_a_folder_can_be_both_synced_and_on_the_network(tmp_path: Path) -> None:
    project = folder_in(tmp_path, "Dropbox", "lab")
    mounts = [Mount(str(tmp_path.resolve()), "smbfs")]
    assert detect(project, mounts=mounts, environment={}, stop_at=tmp_path) == [
        Hazard("cloud", "Dropbox"),
        Hazard("network", "smbfs"),
    ]


@pytest.mark.parametrize(
    ("fstype", "network"),
    [
        ("nfs", True),
        ("NFS4", True),
        ("cifs", True),
        ("smbfs", True),
        ("afpfs", True),
        ("fuse.sshfs", True),
        ("fuse.rclone", True),
        ("ext4", False),
        ("apfs", False),
        ("xfs", False),
        ("tmpfs", False),
        ("fuse.mergerfs", False),
        ("fuseblk", False),
    ],
)
def test_which_file_system_types_are_network_ones(fstype: str, network: bool) -> None:
    assert bool(network_mounts([Mount("/x", fstype)])) is network


def test_the_linux_mount_table_is_read() -> None:
    text = (
        "36 35 98:0 /mnt1 /mnt2 rw,noatime master:1 - ext3 /dev/root rw,errors=continue\n"
        "40 36 0:35 / /mnt/with\\040space rw - nfs4 server:/export rw,vers=4.2\n"
        "garbage line\n"
        "41 36 0:36 / /mnt/optional rw shared:1 master:2 - fuse.sshfs me@host:/ rw\n"
    )
    assert parse_mountinfo(text) == [
        Mount("/mnt2", "ext3"),
        Mount("/mnt/with space", "nfs4"),
        Mount("/mnt/optional", "fuse.sshfs"),
    ]


def test_the_macos_mount_output_is_read() -> None:
    text = (
        "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n"
        "//me@nas._smb._tcp.local/data on /Network/data (smbfs, nodev, nosuid, mounted by me)\n"
        "server:/export on /Network/with space (nfs, nodev)\n"
        "map auto_home on /home/auto (autofs, automounted, nobrowse)\n"
    )
    assert parse_mount_output(text) == [
        Mount("/", "apfs"),
        Mount("/Network/data", "smbfs"),
        Mount("/Network/with space", "nfs"),
        Mount("/home/auto", "autofs"),
    ]
    assert [m.point for m in network_mounts(parse_mount_output(text))] == [
        "/Network/data",
        "/Network/with space",
    ]


def test_a_mount_table_that_cannot_be_read_is_no_mount(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(*args: object, **kwargs: object) -> None:
        raise OSError("no such file")

    monkeypatch.setattr("builtins.open", refuse)
    monkeypatch.setattr(subprocess, "run", refuse)
    assert mount_table() == []


@pytest.mark.skipif(sys.platform == "win32", reason="mount tables are POSIX")
def test_a_mount_point_is_compared_as_text_and_never_resolved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mount whose server is gone does not answer a ``realpath``: asking would hang."""
    project = folder_in(tmp_path, "share", "lab")
    share = str(tmp_path.resolve() / "share")
    calls: list[str] = []
    real = os.path.realpath

    def counted(path: object, *args: object, **kwargs: object) -> str:
        calls.append(os.fspath(path))  # type: ignore[call-overload]
        return real(path, *args, **kwargs)  # type: ignore[call-overload,no-any-return]

    monkeypatch.setattr(os.path, "realpath", counted)
    few = [Mount("/", "ext4"), Mount(share, "nfs4")]
    many = [*few, *(Mount(f"/Network/dead-{n}", "nfs4") for n in range(200))]
    assert detect(project, mounts=few, environment={}, stop_at=tmp_path) == [
        Hazard("network", "nfs4")
    ]
    asked = len(calls)
    calls.clear()
    assert detect(project, mounts=many, environment={}, stop_at=tmp_path) == [
        Hazard("network", "nfs4")
    ]
    assert len(calls) == asked  # no more for two hundred mounts than for two
    assert not any("dead-" in c for c in calls)

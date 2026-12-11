"""Cloud-synced and network folders (ADR 0003, section 2)."""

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
            ("Library", "CloudStorage", "GoogleDrive-me@x.org", "My Drive", "lab"),
            "Google Drive",
        ),
        (("Google Drive", "lab"), "Google Drive"),
        (("Library", "CloudStorage", "Box-Box", "lab"), "Box"),
        (("Box Sync", "lab"), "Box"),
        (("pCloud Drive", "lab"), "pCloud"),
    ],
)
def test_a_folder_a_sync_client_names_is_cloud_synced(
    tmp_path: Path, names: tuple[str, ...], expected: str
) -> None:
    found = detect(folder_in(tmp_path, *names), mounts=LOCAL, environment={})
    assert found == [Hazard("cloud", expected)]
    assert expected in found[0].warning and "conflicted" in found[0].warning
    assert not uses_network_journal(found)


@pytest.mark.parametrize(
    "names",
    [
        ("projects", "lab"),
        ("dropbox-notes", "lab"),
        ("my-onedrive-notes",),
        ("boxes", "lab"),
        ("Library", "Documents", "lab"),
        ("Mobile Documents", "lab"),  # not under Library
    ],
)
def test_an_ordinary_folder_is_not_flagged(
    tmp_path: Path, names: tuple[str, ...]
) -> None:
    assert detect(folder_in(tmp_path, *names), mounts=LOCAL, environment={}) == []


def test_a_marker_file_in_an_ancestor_says_the_folder_is_synced(tmp_path: Path) -> None:
    root = folder_in(tmp_path, "somewhere")
    (root / ".dropbox").write_text("")
    inner = folder_in(root, "deep", "lab")
    assert detect(inner, mounts=LOCAL, environment={}) == [Hazard("cloud", "Dropbox")]
    other = folder_in(tmp_path, "elsewhere", "lab")
    assert detect(other, mounts=LOCAL, environment={}) == []


def test_a_sync_root_named_in_the_environment_counts(tmp_path: Path) -> None:
    root = folder_in(tmp_path, "work-sync")
    inner = folder_in(root, "lab")
    assert detect(inner, mounts=LOCAL, environment={"OneDrive": str(root)}) == [
        Hazard("cloud", "OneDrive")
    ]
    assert (
        detect(inner, mounts=LOCAL, environment={"OneDrive": str(tmp_path / "other")})
        == []
    )


def test_a_link_into_a_synced_folder_is_found_by_where_it_leads(tmp_path: Path) -> None:
    real = folder_in(tmp_path, "Dropbox", "lab")
    link = tmp_path / "shortcut"
    link.symlink_to(real, target_is_directory=True)
    assert detect(link, mounts=LOCAL, environment={}) == [Hazard("cloud", "Dropbox")]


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
    assert detect(project, mounts=mounts, environment={}) == []
    mounts[2] = Mount(str(tmp_path.resolve() / "share" / "deep"), "cifs")
    found = detect(project, mounts=mounts, environment={})
    assert found == [Hazard("network", "cifs")] and uses_network_journal(found)
    assert "one computer at a time" in found[0].warning
    assert detect(folder_in(tmp_path, "local"), mounts=mounts, environment={}) == []


@pytest.mark.skipif(sys.platform == "win32", reason="mount tables are POSIX")
def test_a_folder_can_be_both_synced_and_on_the_network(tmp_path: Path) -> None:
    project = folder_in(tmp_path, "Dropbox", "lab")
    mounts = [Mount(str(tmp_path.resolve()), "smbfs")]
    assert detect(project, mounts=mounts, environment={}) == [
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


def test_this_computers_mount_table_is_a_list_and_never_an_error() -> None:
    assert isinstance(mount_table(), list)


def test_a_mount_table_that_cannot_be_read_is_no_mount(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(*args: object, **kwargs: object) -> None:
        raise OSError("no such file")

    monkeypatch.setattr("builtins.open", refuse)
    monkeypatch.setattr(subprocess, "run", refuse)
    assert mount_table() == []

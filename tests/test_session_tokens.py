"""Session tokens and their files (ADR 0006, section 7)."""

import asyncio
import hashlib
import hmac
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from leaks import Canary, assert_absent

from isd_agent_bridge.host import SessionTokens
from isd_agent_bridge.redact import REMOVED, Redactor
from isd_studio import safeguards, service_secret
from isd_studio.policy.model import SessionRecord, Snapshot
from isd_studio.session_tokens import LIFETIME, Holder, TokenService, holder_proof
from isd_workspace_protocol import Actor, ResourceRef

PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ANOTHER = "0b2c4d6e-8f10-4a19-9d7e-3c5b6f1e2a40"
URL = "http://127.0.0.1:4100"
CHALLENGE = "0123456789abcdef0123456789abcdef"
CLOSED = b'1\n{"closed": true}\n'
POSIX = os.name != "nt"


class World:
    """What a token service asks about: the time, the registry and the sessions."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.forgets = {PROJECT: 0, ANOTHER: 0}
        self.sessions: dict[str, SessionRecord] = {}
        for session, project in (("s1", PROJECT), ("s2", PROJECT), ("far", ANOTHER)):
            self.record(session, project)

    def record(
        self, session: str, project: str = PROJECT, closed: bool = False
    ) -> None:
        self.sessions[session] = SessionRecord(session, project, "ask", closed=closed)

    def service(self) -> TokenService:
        return TokenService(
            URL,
            lambda: Snapshot(self.sessions),
            self.forgets.get,
            clock=lambda: self.now,
        )


@pytest.fixture
def world() -> World:
    return World()


@pytest.fixture
def folder(private_data_directory: Path) -> Path:
    return private_data_directory / "run" / "sessions"


def mint(
    service: TokenService, session: str = "s1", project: str = PROJECT
) -> tuple[str, Path]:
    made = asyncio.run(service.mint(session, ResourceRef(uri=f"isd://{project}/")))
    return made.token.get_secret_value(), made.file


def external(service: TokenService, session: str = "s1") -> tuple[str, Path]:
    made = service.serve_external(session, PROJECT)
    return made.token.get_secret_value(), made.file


def held(path: Path) -> dict[str, object]:
    version, said, end = path.read_bytes().split(b"\n")
    assert (version, end) == (b"1", b"")
    content = json.loads(said)
    assert isinstance(content, dict)
    return content


def test_a_token_names_its_session_and_its_file_says_where_to_send_it(
    world: World, folder: Path
) -> None:
    service = world.service()
    bridge: SessionTokens = service  # what ADR 0002 has the service hand the bridge
    token, file = mint(service)
    assert bridge is service
    found = re.fullmatch(r"ist1\.([0-9a-f]{16})\.[0-9a-f]{64}", token)
    assert found
    holder = service.check(token)
    assert holder == Holder(found[1], "s1", PROJECT, external=False)
    assert holder.actor == Actor(kind="agent", session="s1")
    assert file == folder / f"{os.getpid()}-{found[1]}.token"
    assert held(file) == {"url": URL, "token": token}
    if POSIX:
        assert stat.S_IMODE(file.stat().st_mode) == 0o600
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700


def test_the_secret_is_in_the_tokens_own_file_and_nowhere_else(
    world: World, private_data_directory: Path
) -> None:
    service = world.service()
    token, file = mint(service)
    secret = token.rpartition(".")[2]
    others = [
        path
        for path in private_data_directory.rglob("*")
        if path.is_file() and path != file
    ]
    assert_absent(
        [Canary("token", token), Canary("secret", secret)],
        files=others,
        names=[str(path) for path in private_data_directory.rglob("*")],
    )


def test_nothing_but_the_token_is_taken_for_it(world: World) -> None:
    service = world.service()
    token, _ = mint(service)
    _, token_id, secret = token.split(".")
    for wrong in (
        "",
        token[:-1] + ("0" if token[-1] != "0" else "1"),
        f"ist1.{'0' * 16}.{secret}",
        f"ist2.{token_id}.{secret}",
        f"ist1.{token_id}.{secret.upper()}",
        f"{token}\n",
        f"{token_id}.{secret}",
        secret,
    ):
        assert service.check(wrong) is None, wrong[:12]
    assert service.check(token)


def test_who_knows_only_an_id_changes_nothing(world: World) -> None:
    service = world.service()
    token, file = mint(service)
    world.now += LIFETIME
    assert service.check(token[:-64] + "0" * 64) is None
    assert file.exists()  # a lapsed token is cleared by its holder's call, not this one
    assert service.check(token) is None
    assert not file.exists()


def test_a_token_lapses_unless_it_is_renewed(world: World) -> None:
    service = world.service()
    token, file = mint(service)
    for _ in range(3):
        world.now += LIFETIME - 1
        assert service.check(token)
        asyncio.run(service.renew("s1"))
    world.now += LIFETIME
    with pytest.raises(LookupError):
        asyncio.run(service.renew("s1"))
    assert service.check(token) is None
    assert not file.exists()


def test_renewing_one_session_clears_away_those_that_lapsed(world: World) -> None:
    service = world.service()
    _, first = mint(service, "s1")
    world.now += LIFETIME / 2
    token, second = mint(service, "s2")
    world.now += LIFETIME / 2
    asyncio.run(service.renew("s2"))
    assert not first.exists() and second.exists()
    assert service.check(token)


def test_a_session_has_one_token_and_the_new_one_ends_the_old(world: World) -> None:
    service = world.service()
    first, before = mint(service)
    other, _ = mint(service, "s2")
    second, after = mint(service)
    assert service.check(first) is None and not before.exists()
    assert service.check(second) and after.exists()
    assert service.check(other)


def test_revoking_ends_a_sessions_token_and_removes_its_file(world: World) -> None:
    service = world.service()
    token, file = mint(service)
    other, kept = mint(service, "s2")
    asyncio.run(service.revoke("s1"))
    assert service.check(token) is None and not file.exists()
    assert service.check(other) and kept.exists()


def test_nothing_is_renewed_for_a_session_that_is_closed(world: World) -> None:
    service = world.service()
    token, _ = mint(service)
    world.record("s1", closed=True)
    with pytest.raises(LookupError):
        asyncio.run(service.renew("s1"))
    world.record("s1")
    assert service.check(token)


def test_a_token_is_dead_even_where_its_file_cannot_be_reached(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    def unsafe(inner: str | None = None) -> None:
        raise service_secret.UnsafeLocation("not private")

    service = world.service()
    token, _ = mint(service)
    monkeypatch.setattr(service_secret, "private_folder", unsafe)
    with pytest.raises(service_secret.UnsafeLocation):
        asyncio.run(service.revoke("s1"))
    assert service.check(token) is None


def test_a_token_stands_only_while_its_session_is_open_in_its_project(
    world: World,
) -> None:
    service = world.service()
    token, _ = mint(service)
    for closed, project in ((True, PROJECT), (False, ANOTHER)):
        world.record("s1", project, closed)
        assert service.check(token) is None
    del world.sessions["s1"]
    assert service.check(token) is None
    # the settings may be read before the session's record is: the token is not ended
    world.record("s1")
    assert service.check(token)


def test_a_forget_ends_every_token_made_before_it(world: World) -> None:
    service = world.service()
    token, file = mint(service)
    other, _ = mint(service, "far", ANOTHER)
    world.forgets[PROJECT] = 1  # forgotten, and opened again before anyone looked
    assert service.check(token) is None and not file.exists()
    assert service.check(other)
    token, _ = mint(service)
    del world.forgets[PROJECT]  # forgotten now
    assert service.check(token) is None


def test_no_token_is_made_for_a_project_the_registry_does_not_hold(
    world: World, folder: Path
) -> None:
    del world.forgets[PROJECT]
    with pytest.raises(LookupError):
        mint(world.service())
    assert not list(folder.glob("*"))


def test_closing_a_project_ends_its_tokens_and_no_others(world: World) -> None:
    service = world.service()
    token, file = mint(service)
    outside, marked = external(service, "s2")
    other, kept = mint(service, "far", ANOTHER)
    service.close_project(PROJECT)
    assert service.check(token) is None and not file.exists()
    assert service.check(outside) is None and marked.read_bytes() == CLOSED
    assert service.check(other) and kept.exists()


def test_an_external_sessions_file_keeps_its_place(world: World, folder: Path) -> None:
    service = world.service()
    first, file = external(service)
    assert file == folder / "external-s1.token"
    second, again = external(service)
    assert again == file and held(file) == {"url": URL, "token": second}
    assert service.check(first) is None
    world.now += 30 * 24 * 3600  # its limits are its session's, not its token's
    holder = service.check(second)
    assert holder and holder.external
    service.close()
    assert file.read_bytes() == CLOSED
    third, replaced = external(world.service())  # the next to own the project
    assert replaced == file and held(file)["token"] == third


def test_a_service_marks_closed_only_what_it_wrote(world: World) -> None:
    before, now = world.service(), world.service()
    external(before)
    token, file = external(now)
    before.close()
    assert held(file)["token"] == token


def test_a_revoked_external_session_is_refused_and_its_file_goes(world: World) -> None:
    service = world.service()
    token, file = external(service)
    del world.sessions["s1"]  # revoked in another service, which removes the record
    assert service.check(token) is None
    assert not file.exists()


def test_an_external_sessions_id_names_a_file_in_the_folder(world: World) -> None:
    for session in ("../s1", "a/b", "", "s" * 65):
        with pytest.raises(ValueError):
            world.service().serve_external(session, PROJECT)


def test_a_sweep_removes_only_what_launches_that_ended_left(
    world: World, folder: Path
) -> None:
    first = world.service()
    token, file = mint(first)
    _, outside = external(first, "s2")
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    left = folder / f"{ended.pid}-{'a' * 16}.token"
    old, young = folder / f".token-{'b' * 16}.tmp", folder / f".token-{'c' * 16}.tmp"
    for path in (left, old, young):
        path.write_bytes(b"left")
    os.utime(old, (0, 0))
    second = world.service()  # beside the first, which runs
    second.sweep()
    assert not left.exists() and not old.exists() and young.exists()
    assert file.exists() and outside.exists() and first.check(token)
    assert second.check(token) is None  # a token is its service's alone


def test_a_service_that_stops_removes_its_files_and_makes_no_more(
    world: World, folder: Path
) -> None:
    service = world.service()
    token, _ = mint(service)
    other, _ = mint(service, "far", ANOTHER)
    service.close()
    assert service.check(token) is None and service.check(other) is None
    assert not list(folder.glob("*"))
    with pytest.raises(RuntimeError):
        mint(service)
    assert not list(folder.glob("*"))


def test_the_proof_is_the_holders_to_work_out_and_for_a_live_token_only(
    world: World,
) -> None:
    service = world.service()
    token, _ = mint(service)
    _, token_id, secret = token.split(".")
    key = hashlib.sha256(secret.encode()).digest()
    message = b"isd-studio token proof v1\x00" + CHALLENGE.encode()
    expected = hmac.new(key, message, hashlib.sha256).hexdigest()
    assert service.proof(token_id, CHALLENGE) == expected
    assert holder_proof(token, CHALLENGE) == expected
    assert holder_proof(token, "0" * 32) != expected
    assert expected != service_secret.proof(secret, CHALLENGE)
    assert service.proof("0" * 16, CHALLENGE) is None
    world.record("s1", closed=True)
    assert service.proof(token_id, CHALLENGE) is None
    world.record("s1")
    world.now += LIFETIME
    assert service.proof(token_id, CHALLENGE) is None


def test_the_redactor_removes_a_token_and_keeps_its_id(world: World) -> None:
    token, _ = mint(world.service())
    _, token_id, secret = token.split(".")
    for said in (f"sent {token} on", f"the secret {secret}"):
        assert secret not in safeguards.SECRETS.text(said)
    # and by its shape, one that this process never made
    assert Redactor(shapes=True).text(token) == f"ist1.{token_id}.{REMOVED}"


@pytest.mark.skipif(not POSIX, reason="POSIX modes")
def test_a_folder_found_open_to_others_is_closed_to_them(
    world: World, folder: Path
) -> None:
    folder.mkdir(parents=True, mode=0o700)
    folder.chmod(0o755)
    mint(world.service())
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700


@pytest.mark.skipif(not POSIX, reason="symbolic links")
def test_a_folder_that_is_not_the_services_own_is_refused(
    world: World, folder: Path, tmp_path: Path
) -> None:
    folder.parent.mkdir(parents=True, mode=0o700)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    folder.symlink_to(elsewhere)
    with pytest.raises(service_secret.UnsafeLocation):
        mint(world.service())
    assert not list(elsewhere.iterdir())


def test_what_the_service_holds_of_a_token_prints_neither_it_nor_its_hash(
    world: World,
) -> None:
    service = world.service()
    secret = mint(service)[0].rpartition(".")[2]
    digest = hashlib.sha256(secret.encode()).digest()
    shown = repr(vars(service))
    assert secret not in shown and repr(digest)[2:-1] not in shown


def test_a_file_that_cannot_be_removed_keeps_no_other(
    world: World, folder: Path
) -> None:
    service = world.service()
    first, stuck = mint(service)
    _, second = mint(service, "s2")
    _, outside = external(service, "far")
    stuck.unlink()
    stuck.mkdir()
    service.close()
    assert service.check(first) is None and not second.exists()
    assert outside.read_bytes() == CLOSED


def test_a_sweep_leaves_what_it_cannot_remove_and_goes_on(
    world: World, folder: Path
) -> None:
    mint(world.service())
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    (folder / f"{ended.pid}-{'a' * 16}.token").mkdir()
    (folder / f"9999999999-{'b' * 16}.token").write_bytes(b"left")
    left = folder / f"{ended.pid}-{'c' * 16}.token"
    left.write_bytes(b"left")
    world.service().sweep()
    assert not left.exists()


def test_a_tokens_file_is_named_from_the_root(
    world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "data").mkdir(mode=0o700)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", "data")
    assert mint(world.service())[1].is_absolute()

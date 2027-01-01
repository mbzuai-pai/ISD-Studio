"""What the service passes the bridge: one object, holding what ADR 0002 section 1 lists."""

import ast
import asyncio
import dataclasses
import re
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import SecretStr

from isd_agent_bridge import (
    ApprovalReply,
    Authorize,
    BridgeHost,
    Json,
    LogStamp,
    MintedToken,
    References,
    RunLog,
    RunRecords,
    SessionInfo,
    SessionTokens,
    UserTurn,
    WorkspaceApprovals,
)
from isd_agent_bridge import host as host_module
from isd_workspace_protocol import Actor, Command, ResourceRef

ROOT = Path(__file__).resolve().parents[1]
ADR = ROOT / "docs" / "adr" / "0002-agent-adapter-interface.md"
PROJECT = ResourceRef(uri="isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/")

# The list in ADR 0002, section 1, in its words, one entry per item.
THE_LIST = [
    "the data directory",
    "the functions that mint, renew and revoke session tokens",
    "`authorize`",
    "the workspace service's handling of a pending approval (handing it to the session, answering it, expiring it)",
    "resolving and pinning references and freezing a selection",
    "run records and access to `studio.sqlite3`",
    "the `isd-runtime mcp` command",
    "the child-process environment with Studio's variables removed and the Linux library path restored",
]
THE_OBJECT = (
    "The service passes these as one object whose type `isd_agent_bridge` defines"
)


def section_one() -> str:
    text = ADR.read_text(encoding="utf-8")
    _, _, after = text.partition("### 1. Where the bridge runs")
    section, _, _ = after.partition("### 2.")
    return " ".join(section.split())


def quotations(source: str) -> list[str]:
    """Each ``ADR 0002, section 1: "..."`` in the docstrings of a module."""
    found: list[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            for match in re.finditer(
                r'ADR 0002, section 1: "(.+?)"', node.value, re.DOTALL
            ):
                found.append(" ".join(match.group(1).split()))
    return found


def test_every_member_quotes_the_adr_and_the_quotations_are_in_it() -> None:
    adr = section_one()
    found = quotations(Path(host_module.__file__).read_text(encoding="utf-8"))
    assert found, "the members cite the ADR"
    for quotation in found:
        assert quotation in adr, quotation


def test_the_members_are_the_adrs_list_and_nothing_else() -> None:
    found = quotations(Path(host_module.__file__).read_text(encoding="utf-8"))
    assert sorted(set(found) - {THE_OBJECT}) == sorted(THE_LIST)
    assert THE_OBJECT in found
    adr = section_one()
    assert all(item in adr for item in [*THE_LIST, THE_OBJECT])
    assert [f.name for f in dataclasses.fields(BridgeHost)] == [
        "data_dir",
        "tokens",
        "authorize",
        "workspace_approvals",
        "references",
        "runs",
        "mcp_command",
        "child_environment",
    ]


class Tokens:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.live: set[str] = set()

    async def mint(self, session_id: str, project: ResourceRef) -> MintedToken:
        self.live.add(session_id)
        return MintedToken(
            SecretStr(f"{session_id}-token"), self.directory / f"{session_id}.token"
        )

    async def renew(self, session_id: str) -> None:
        assert session_id in self.live

    async def revoke(self, session_id: str) -> None:
        self.live.discard(session_id)


async def authorize(command: Command, actor: Actor, targets: Sequence[Json]) -> Json:
    return {"decision": "allow"}


class Approvals:
    def __init__(self) -> None:
        self.answered: list[ApprovalReply] = []
        self.expired: list[str] = []

    async def answer(self, reply: ApprovalReply) -> None:
        self.answered.append(reply)

    async def expire(self, approval_id: str) -> None:
        self.expired.append(approval_id)

    def mark(self) -> int:
        return 1

    def stopped(self, session_id: str, since: int) -> None:
        pass


class Refs:
    async def resolve(self, ref: ResourceRef) -> Json:
        return {"uri": ref.uri}

    async def pin(self, session: SessionInfo, turn: UserTurn) -> UserTurn:
        return turn.model_copy(update={"message_id": f"{session.session_id}-pinned"})

    async def freeze_selection(self, project: ResourceRef) -> ResourceRef:
        return ResourceRef(uri=project.uri + "selection/01JXXXXXXXXXXXXXXXXXXXXXXX")


class Log:
    def __init__(self) -> None:
        self.content: bytes | None = None

    def read(self) -> bytes | None:
        return self.content

    def stamp(self) -> LogStamp | None:
        if self.content is None:
            return None
        return LogStamp(0, 0, len(self.content), 0, 0)

    def append(self, data: bytes) -> LogStamp:
        self.content = (self.content or b"") + data
        return LogStamp(0, 0, len(self.content), 0, 0)

    def mark_altered(self) -> None:
        pass


class Runs:
    def __init__(self) -> None:
        self.open: dict[str, str] = {}

    async def start(self, project: ResourceRef, session_id: str) -> str:
        run_id = f"run-{len(self.open) + 1}"
        self.open[run_id] = session_id
        return run_id

    async def finish(self, project: ResourceRef, run_id: str) -> None:
        del self.open[run_id]

    async def reopen(self, project: ResourceRef, run_id: str) -> None:
        self.open[run_id] = run_id

    def events(self, project: ResourceRef, run_id: str) -> RunLog:
        return Log()

    @contextmanager
    def database(self, project: ResourceRef) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(":memory:")
        try:
            yield connection
        finally:
            connection.close()


def make_host(tmp_path: Path) -> BridgeHost:
    # Each double is held as the protocol, so the type checker proves that it fits.
    tokens: SessionTokens = Tokens(tmp_path)
    check: Authorize = authorize
    approvals: WorkspaceApprovals = Approvals()
    references: References = Refs()
    runs: RunRecords = Runs()
    return BridgeHost(
        data_dir=tmp_path,
        tokens=tokens,
        authorize=check,
        workspace_approvals=approvals,
        references=references,
        runs=runs,
        mcp_command=("isd-runtime", "mcp"),
        child_environment=lambda: {"PATH": "/usr/bin"},
    )


def test_a_host_built_from_doubles_is_used_through_its_protocols(
    tmp_path: Path,
) -> None:
    async def use() -> None:
        host = make_host(tmp_path)
        minted = await host.tokens.mint("s1", PROJECT)
        assert minted.file.parent == host.data_dir
        assert minted.token.get_secret_value() == "s1-token"
        assert "s1-token" not in repr(minted)  # the token does not show in a log line
        await host.tokens.renew("s1")
        await host.tokens.revoke("s1")

        now = datetime.now(UTC)
        session = SessionInfo(
            session_id="s1",
            run_id="r1",
            provider="codex",
            native_id="n1",
            project=PROJECT,
            title=None,
            created_at=now,
            updated_at=now,
            state="idle",
            resumable=True,
        )
        pinned = await host.references.pin(session, UserTurn(message_id="m1", text=""))
        assert pinned.message_id == "s1-pinned"
        assert (await host.references.resolve(PROJECT)) == {"uri": PROJECT.uri}
        assert (await host.references.freeze_selection(PROJECT)).uri.startswith(
            PROJECT.uri
        )

        run_id = await host.runs.start(PROJECT, "s1")
        events = host.runs.events(PROJECT, run_id)
        assert events.read() is None and events.append(b"{}").size == 2
        with host.runs.database(PROJECT) as database:
            assert database.execute("select 1").fetchone() == (1,)
        await host.runs.finish(PROJECT, run_id)

        await host.workspace_approvals.answer(
            ApprovalReply(approval_id="a", option="deny")
        )
        await host.workspace_approvals.expire("b")

    asyncio.run(use())


def test_the_host_is_one_frozen_object_and_hands_out_fresh_environments(
    tmp_path: Path,
) -> None:
    host = make_host(tmp_path)
    with pytest.raises(dataclasses.FrozenInstanceError):
        host.data_dir = tmp_path / "elsewhere"  # type: ignore[misc]
    assert host.mcp_command == ("isd-runtime", "mcp")
    first = host.child_environment()
    first["EXTRA"] = "1"
    assert "EXTRA" not in host.child_environment()

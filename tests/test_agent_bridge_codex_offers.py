"""What an offer of Codex sends to Codex, over the stand-in: no thread, no sign-in."""

import asyncio
from pathlib import Path

from agent_bridge_codex_support import FakeCodex, cleanup, server_pids
from agent_bridge_process_support import process_is_alive, scenario, wait_until

from isd_agent_bridge.core import Core


@scenario
async def test_an_offer_reads_the_account_and_the_models_and_nothing_else(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    try:
        (offer,) = await Core({"codex": fake.adapter}).offers()
        assert offer.problems == {}
        assert offer.status is not None and offer.status.version == "0.160.1"
        assert offer.tested_version == "0.160.1"
        assert offer.auth is not None and offer.auth.state == "signed-in"
        assert offer.models is not None
        assert [m.id for m in offer.models] == ["fake-small"]
        assert "example.invalid" not in offer.model_dump_json()
        sent = {e["method"] for e in fake.log() if e.get("event") == "received"}
        assert sent <= {"initialize", "initialized", "account/read", "model/list"}
        assert fake.received("account/read") == [{"refreshToken": False}]
        assert server_pids(fake)
        assert not [pid for pid in server_pids(fake) if process_is_alive(pid)]
    finally:
        cleanup(fake)


@scenario
async def test_a_stop_ends_the_process_an_offer_is_waiting_for(tmp_path: Path) -> None:
    fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_NEVER": "model/list"})
    try:
        core = Core({"codex": fake.adapter})
        waiting = asyncio.ensure_future(core.offers())
        await wait_until(lambda: bool(fake.received("model/list")), what="the ask")
        await core.stop_offers()
        (offer,) = await waiting
        assert "stopping" in offer.problems["models"]
        await wait_until(
            lambda: not any(process_is_alive(pid) for pid in server_pids(fake)),
            what="the processes end",
        )
    finally:
        cleanup(fake)

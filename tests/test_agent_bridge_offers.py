"""What a runtime offers before there is a session of it, over the fake runtime."""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import pytest

from isd_agent_bridge import AdapterError
from isd_agent_bridge import offers as offers_module
from isd_agent_bridge.core import Core
from isd_agent_bridge.fake import FakeAdapter
from isd_agent_bridge.offers import KEPT, Offers


class Counted(FakeAdapter):
    """The fake, which counts what it is asked, and can wait or fail."""

    def __init__(self) -> None:
        super().__init__()
        self.asked: list[str] = []
        self.gate: asyncio.Event | None = None
        self.fails: dict[str, Exception] = {}

    async def _count(self, what: str) -> None:
        self.asked.append(what)
        if self.gate is not None:
            await self.gate.wait()
        if what in self.fails:
            raise self.fails[what]

    async def auth_status(self) -> Any:
        await self._count("auth")
        return await super().auth_status()

    async def list_models(self) -> Any:
        await self._count("models")
        return await super().list_models()

    async def sign_in(self, *args: Any, **kwargs: Any) -> Any:
        raise AssertionError("an offer never signs in")


def run(test: Callable[[], Awaitable[None]]) -> None:
    async def go() -> None:
        async with asyncio.timeout(10):
            await test()

    asyncio.run(go())


def test_an_offer_has_every_part_and_no_answer_of_the_runtimes_own() -> None:
    async def test() -> None:
        (offer,) = await Core({"fake": Counted()}).offers()
        assert offer.provider == "fake" and offer.problems == {}
        assert offer.status is not None and offer.status.version == "fake-1"
        assert offer.auth is not None and offer.capabilities is not None
        assert offer.models is not None
        assert [m.id for m in offer.models if m.default] == ["fake-small"]
        assert '"raw"' not in offer.model_dump_json()
        assert offer.tested_version is None  # no range, so no version to ask for

    run(test)


def test_a_part_that_cannot_be_had_is_left_out_with_its_reason(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def test() -> None:
        fake = Counted()
        fake.fails = {
            "auth": OSError("/somewhere/bin/codex: it is not there"),
            "models": AdapterError("Codex did not answer model/list"),
        }
        with caplog.at_level(logging.WARNING):
            (offer,) = await Core({"fake": fake}).offers()
        assert offer.auth is None and offer.models is None
        assert offer.status is not None and offer.capabilities is not None
        assert offer.problems == {
            "auth": "It could not be read.",
            "models": "Codex did not answer model/list",
        }
        assert "somewhere" not in offer.model_dump_json() + caplog.text
        assert "OSError" in caplog.text

    run(test)


def test_the_account_and_the_models_are_kept_and_a_failure_is_not() -> None:
    async def test() -> None:
        fake, now = Counted(), [0.0]
        offers = Offers({"fake": fake}, clock=lambda: now[0])
        await offers.all()
        await offers.all()
        assert sorted(fake.asked) == ["auth", "models"]
        now[0] = KEPT + 1
        await offers.all()
        assert len(fake.asked) == 4
        await offers.all(fresh=True)
        assert len(fake.asked) == 6
        fake.fails = {"models": AdapterError("not now")}
        await offers.all(fresh=True)
        fake.fails = {}
        (offer,) = await offers.all()
        assert offer.models is not None and fake.asked[8:] == ["models"]

    run(test)


def test_those_who_ask_at_once_share_one_asking_and_one_who_goes_ends_nothing() -> None:
    async def test() -> None:
        fake = Counted()
        fake.gate = asyncio.Event()
        offers = Offers({"fake": fake})
        first = asyncio.ensure_future(offers.all())
        second = asyncio.ensure_future(offers.all())
        await asyncio.sleep(0.05)
        first.cancel()
        await asyncio.sleep(0.05)
        fake.gate.set()
        (offer,) = await second
        assert offer.problems == {} and sorted(fake.asked) == ["auth", "models"]

    run(test)


def test_a_fresh_ask_is_not_answered_by_one_that_began_before_it() -> None:
    async def test() -> None:
        fake = Counted()
        fake.gate = asyncio.Event()
        offers = Offers({"fake": fake})
        first = asyncio.ensure_future(offers.all())
        await asyncio.sleep(0.05)
        # the person has signed in since, and asks again
        again = [asyncio.ensure_future(offers.all(fresh=True)) for _ in range(2)]
        await asyncio.sleep(0.05)
        assert sorted(fake.asked) == ["auth", "models"]
        fake.gate.set()
        await first
        await asyncio.gather(*again)
        # one asking more, which the two share
        assert sorted(fake.asked) == ["auth", "auth", "models", "models"]

    run(test)


def test_a_part_that_does_not_answer_is_given_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(offers_module, "LIMIT", 0.05)

    async def test() -> None:
        fake = Counted()
        fake.gate = asyncio.Event()
        offers = Offers({"fake": fake})
        (offer,) = await offers.all()
        assert offer.status is not None
        late = "It did not answer in time."
        assert offer.problems == {"auth": late, "models": late}
        await offers.all()  # and is asked for again
        assert len(fake.asked) == 4

    run(test)


def test_a_stop_gives_up_what_is_being_asked_and_nothing_is_asked_after_it() -> None:
    async def test() -> None:
        fake = Counted()
        fake.gate = asyncio.Event()
        offers = Offers({"fake": fake})
        waiting = asyncio.ensure_future(offers.all())
        await asyncio.sleep(0.05)
        await offers.close()
        (offer,) = await waiting
        assert set(offer.problems) == {"auth", "models"}
        assert "stopping" in offer.problems["models"]
        (offer,) = await offers.all(fresh=True)
        assert offer.status is None and len(fake.asked) == 2

    run(test)

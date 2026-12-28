"""What each runtime offers before there is a session of it, for the window's choice.

Each part is asked for by itself, so one that cannot be had is left out with its reason
and the others stand. Nothing here starts a session or a sign-in. The account and the
models cost a process of the runtime, so their answers are kept for a while, and those
who ask at once share one asking.
"""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Mapping
from typing import Any, Final

from isd_agent_bridge.errors import AdapterError
from isd_agent_bridge.interface import AgentAdapter
from isd_agent_bridge.wire import ProviderAuth, ProviderModel, ProviderOffer

KEPT: Final = 60.0
"""Seconds that the account's state and the list of models are kept."""
LIMIT: Final = 20.0
"""Seconds that one part is waited for."""

_log = logging.getLogger(__name__)

_STOPPING: Final = "The service is stopping."

__all__ = ["KEPT", "LIMIT", "Offers", "ProviderOffer"]


async def _auth(adapter: AgentAdapter) -> ProviderAuth:
    status = await adapter.auth_status()
    return ProviderAuth.model_validate(status.model_dump(exclude={"raw"}))


async def _models(adapter: AgentAdapter) -> list[ProviderModel]:
    return [
        ProviderModel.model_validate(model.model_dump(exclude={"raw"}))
        for model in await adapter.list_models()
    ]


def _why(error: Exception) -> str:
    if isinstance(error, TimeoutError):
        return "It did not answer in time."
    if isinstance(error, AdapterError):
        return str(error)  # the adapter's own words, with no secret
    # what another error says may name a path
    _log.warning("a runtime could not be asked: %s", type(error).__name__)
    return "It could not be read."


class Offers:
    """The offers of the runtimes of one core."""

    def __init__(
        self,
        adapters: Mapping[str, AgentAdapter],
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._adapters = adapters
        self._clock = clock
        self._kept: dict[tuple[str, str], tuple[float, Any]] = {}
        self._asking: dict[tuple[str, str], asyncio.Task[Any]] = {}
        self._closed = False

    async def all(self, *, fresh: bool = False) -> list[ProviderOffer]:
        """One offer for each runtime. ``fresh`` asks again for what is kept."""
        asked = (self._one(name, fresh) for name in self._adapters)
        return list(await asyncio.gather(*asked))

    async def models(self, name: str) -> list[ProviderModel]:
        """The models that one runtime offers. Raises where they cannot be had."""
        adapter = self._adapters[name]
        key = (name, "models")
        models: list[ProviderModel] = await self._had(
            key, lambda: _models(adapter), KEPT, False
        )
        return models

    async def close(self) -> None:
        """Give up what is being asked, which ends its process, and ask nothing more."""
        self._closed = True
        asking = list(self._asking.values())
        for task in asking:
            task.cancel()
        if asking:
            await asyncio.wait(asking)

    async def _one(self, name: str, fresh: bool) -> ProviderOffer:
        adapter = self._adapters[name]
        problems: dict[str, str] = {}

        async def part(
            what: str, ask: Callable[[], Awaitable[Any]], keep: float = 0.0
        ) -> Any:
            try:
                return await self._had((name, what), ask, keep, fresh)
            except Exception as error:  # noqa: BLE001 - each part by itself
                problems[what] = _why(error)
                return None

        status, capabilities, auth, models = await asyncio.gather(
            part("status", adapter.discover),
            part("capabilities", adapter.capabilities),
            part("auth", lambda: _auth(adapter), KEPT),
            part("models", lambda: _models(adapter), KEPT),
        )
        return ProviderOffer(
            provider=name,
            status=status,
            auth=auth,
            capabilities=capabilities,
            models=models,
            problems=problems,
            tested_version=getattr(adapter, "tested_version", None),
        )

    async def _had(
        self,
        key: tuple[str, str],
        ask: Callable[[], Awaitable[Any]],
        keep: float,
        fresh: bool,
    ) -> Any:
        kept = self._kept.get(key)
        if kept is not None and not fresh and self._clock() - kept[0] < keep:
            return kept[1]
        task = self._asking.get(key)
        if task is not None and fresh:
            # it began before this was asked, so its answer may be older: let it end,
            # and share an asking that begins after it
            await asyncio.wait({task})
            task = self._asking.get(key)
        if task is None:
            if self._closed:
                raise AdapterError(_STOPPING)
            task = self._asking[key] = asyncio.ensure_future(self._ask(key, ask, keep))
            # those who asked may all have gone: what it raised is then no one's
            task.add_done_callback(lambda done: done.cancelled() or done.exception())
        # not awaited itself: who goes away does not end it for the others
        await asyncio.wait({task})
        if task.cancelled():
            raise AdapterError(_STOPPING)
        return task.result()

    async def _ask(
        self, key: tuple[str, str], ask: Callable[[], Awaitable[Any]], keep: float
    ) -> Any:
        try:
            async with asyncio.timeout(LIMIT):
                value = await ask()
        except BaseException:
            self._kept.pop(key, None)  # it is not what holds now
            raise
        finally:
            del self._asking[key]
        if keep:
            self._kept[key] = self._clock(), value
        return value

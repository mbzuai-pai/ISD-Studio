"""Keeps the service's secrets out of its logs and its crash dumps (ADR 0006, section 9)."""

import logging
import sys

from isd_agent_bridge.redact import RedactingFilter, Redactor

# Every secret the service creates or loads is added here, so that no log line holds it.
SECRETS = Redactor(shapes=True)
_FILTER = RedactingFilter(SECRETS)


def protect_logs(*secrets: str) -> None:
    """Register ``secrets`` and put the redacting filter on every handler there is.

    Call it once logging is set up: uvicorn adds its own handlers when its configuration
    is made. A library that adds a handler later is not covered.
    """
    SECRETS.add(*secrets)
    root = logging.getLogger()
    if not root.handlers:
        # what logging does without a handler, a warning on standard error, with a filter
        handler: logging.Handler = logging.StreamHandler()
        handler.setLevel(logging.WARNING)
        root.addHandler(handler)
    loggers = [root, *logging.Logger.manager.loggerDict.values()]
    for logger in loggers:
        if isinstance(logger, logging.Logger):
            for handler in logger.handlers:
                handler.addFilter(_FILTER)  # adds it once


def harden_process() -> None:
    """No core file, and on Linux no reading of this process's memory and environment by
    another process of the same user. Children inherit the core limit.

    The crash reports that macOS and Windows write by themselves are not covered.
    """
    if sys.platform != "win32":
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform == "linux":
        import ctypes

        pr_set_dumpable = 4
        ctypes.CDLL(None).prctl(pr_set_dumpable, 0, 0, 0, 0)

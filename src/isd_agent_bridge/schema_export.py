"""Export the JSON Schema of the bridge's public models (ADR 0002, section 1).

The schema is committed at ``schema/bridge.schema.json``, next to this module, and the
frontend's TypeScript types are generated from it. A test fails when the committed file
differs from what the models give, so a change to a model comes with its schema:

    uv run --no-sync python -m isd_agent_bridge.schema_export --write
    uv run --no-sync python -m isd_agent_bridge.schema_export --check

The schema holds the models that cross the boundary between the service and the panel.
``x-eventData`` and ``x-requestDetail`` say which model is the ``data`` of each kind of
event and the ``detail`` of each kind of request (``payloads``).
``SessionSecrets`` is left out because a secret never crosses it, and so is
``PreparedTurn``, which only the core hands to an adapter. Every model is described by
the shape it is validated against. The protocol's models that these use
(``ResourceRef``, ``WorkspaceView`` and what they hold) are repeated here under the
names they have in the protocol's own schema, from the same models, so the two files
describe them alike.
"""

import argparse
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from pydantic import BaseModel
from pydantic.json_schema import models_json_schema

from isd_agent_bridge.index import ListedSession
from isd_agent_bridge.interface import (
    ApprovalReply,
    ApprovalRequest,
    AuthStatus,
    BridgeEvent,
    Capabilities,
    ExecutionPolicy,
    McpServer,
    ModelOption,
    RuntimeStatus,
    SessionApproval,
    SessionInfo,
    SessionSpec,
    UserTurn,
)
from isd_agent_bridge.payloads import (
    EVENT_DATA,
    REQUEST_DETAIL,
    SCOPE_ITEMS,
    RequestRecord,
)
from isd_agent_bridge.wire import (
    AgentError,
    ConfigureSession,
    ForkSession,
    MessageRequest,
    NameSession,
    ProviderOffer,
    ReplyRequest,
    ResumeSession,
    Sent,
    SessionView,
    StartSession,
    StreamEnd,
    StreamReset,
    Withdrawn,
    WithdrawStart,
)

SCHEMA_PATH = Path(__file__).resolve().parent / "schema" / "bridge.schema.json"

# Roots of the schema. Models they use (ApprovalOption, for one) follow by reference.
PUBLIC_MODELS: tuple[type[BaseModel], ...] = (
    RuntimeStatus,
    AuthStatus,
    ModelOption,
    Capabilities,
    ExecutionPolicy,
    McpServer,
    BridgeEvent,
    ApprovalRequest,
    ApprovalReply,
    SessionApproval,
    SessionSpec,
    SessionInfo,
    UserTurn,
    RequestRecord,
    # what the /agent/* routes take and answer
    ListedSession,
    ProviderOffer,
    SessionView,
    MessageRequest,
    Sent,
    ReplyRequest,
    ConfigureSession,
    StartSession,
    ResumeSession,
    ForkSession,
    NameSession,
    WithdrawStart,
    Withdrawn,
    AgentError,
    StreamReset,
    StreamEnd,
    *dict.fromkeys(
        (*EVENT_DATA.values(), *REQUEST_DETAIL.values(), *SCOPE_ITEMS.values())
    ),
)


def _named(models: Mapping[Any, type[BaseModel]]) -> dict[str, str]:
    return {kind: f"#/$defs/{model.__name__}" for kind, model in models.items()}


def build_schema() -> dict[str, Any]:
    _, definitions = models_json_schema(
        [(model, "validation") for model in PUBLIC_MODELS],
        ref_template="#/$defs/{model}",
    )
    defs: dict[str, Any] = dict(sorted(definitions["$defs"].items()))
    for definition in defs.values():
        for prop in definition.get("properties", {}).values():
            prop.pop("title", None)  # Pydantic's "Field Name" titles carry nothing
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "ISD Studio agent bridge",
        "$defs": defs,
        "x-eventData": _named(EVENT_DATA),
        "x-requestDetail": _named(REQUEST_DETAIL),
        "x-scopeItems": _named(SCOPE_ITEMS),
    }


def render() -> str:
    """The committed file's exact text: sorted keys, two spaces, one final newline."""
    return (
        json.dumps(build_schema(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m isd_agent_bridge.schema_export")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--write", action="store_true", help="write the schema file")
    action.add_argument(
        "--check", action="store_true", help="fail when the schema file is out of date"
    )
    parser.add_argument(
        "--path", type=Path, default=SCHEMA_PATH, help=argparse.SUPPRESS
    )
    args = parser.parse_args(argv)

    text = render()
    if args.write:
        args.path.parent.mkdir(parents=True, exist_ok=True)
        args.path.write_text(text, encoding="utf-8", newline="\n")
        return 0
    current = args.path.read_text(encoding="utf-8") if args.path.exists() else None
    if current != text:
        print(
            "The bridge schema is out of date. Regenerate it with "
            "`python -m isd_agent_bridge.schema_export --write` and commit the result.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Write the window's TypeScript types of the agent bridge, or check them.

    python packaging/generate_agent_bridge_types.py           # write the file
    python packaging/generate_agent_bridge_types.py --check   # exit 1 if it differs

The source is ``src/isd_agent_bridge/schema/bridge.schema.json``, which
``python -m isd_agent_bridge.schema_export`` writes from the bridge's models. The
TypeScript is written by the generator of the workspace protocol,
``generate_workspace_protocol``. This script adds what only the bridge's schema asks:

* an event, a request and a session scope are each a union by ``kind``, from the maps
  ``x-eventData``, ``x-requestDetail`` and ``x-scopeItems``;
* a definition that the protocol's schema has too, and that is written the same, is
  imported from the protocol's types;
* a field that takes any value is ``unknown``;
* the property that tells models in a union apart is required. The schema gives it a
  default and leaves it optional, and the service refuses a message without it.

A test runs ``--check``.
"""

import argparse
import json
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import generate_workspace_protocol as protocol  # beside this file

ROOT = protocol.ROOT
SCHEMA_PATH = ROOT / "src/isd_agent_bridge/schema/bridge.schema.json"
TYPES_PATH = ROOT / "apps/desktop/src/agent-bridge/types.ts"
PROTOCOL_TYPES = "../workspace-protocol/types"

HEADER = """\
// Generated from src/isd_agent_bridge/schema/bridge.schema.json by
// packaging/generate_agent_bridge_types.py. Do not edit: change the bridge's models, write the
// schema (python -m isd_agent_bridge.schema_export --write) and run that script. A test fails
// when this file is out of date.
"""

# The unions by ``kind``: the model, the property whose type the kind decides, the schema's map
# from kind to type, and the name of the list of kinds.
UNIONS = {
    "BridgeEvent": ("data", "x-eventData", "EVENT_KINDS"),
    "ApprovalRequest": ("detail", "x-requestDetail", "REQUEST_KINDS"),
    "SessionScope": ("items", "x-scopeItems", "SCOPE_KINDS"),
}


def model_of(reference: str) -> str:
    return reference.removeprefix("#/$defs/")


def nodes(value: Any) -> Iterator[dict[str, Any]]:
    """Every object in ``value``, itself included."""
    if isinstance(value, dict):
        yield value
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            yield from nodes(item)


def names_in(value: Any) -> set[str]:
    return {model_of(node["$ref"]) for node in nodes(value) if "$ref" in node}


def any_as_unknown(node: dict[str, Any]) -> dict[str, Any]:
    """``node`` with each schema in it that allows any value written as ``unknown``."""
    if not set(node) - protocol.IGNORED - {"description", "deprecated"}:
        return {**node, "x-tsType": "unknown"}
    out = dict(node)
    if "properties" in out:
        out["properties"] = {k: any_as_unknown(v) for k, v in out["properties"].items()}
    for key in ("items", "additionalProperties"):
        if isinstance(out.get(key), dict):
            out[key] = any_as_unknown(out[key])
    for key in ("anyOf", "allOf", "oneOf", "prefixItems"):
        if key in out:
            out[key] = [any_as_unknown(n) for n in out[key]]
    return out


def require_tags(defs: dict[str, Any]) -> None:
    for node in list(nodes(defs)):
        if "discriminator" in node:
            tag = node["discriminator"]["propertyName"]
            for reference in node["discriminator"]["mapping"].values():
                model = defs[model_of(reference)]
                model["required"] = sorted({*model.get("required", []), tag})


def shared(defs: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """The names that the protocol's types have, written as they would be here."""

    def text(name: str, node: dict[str, Any]) -> str:
        # the bridge's schema file has its keys sorted, the protocol's does not
        return protocol.declaration(name, json.loads(json.dumps(node, sort_keys=True)))

    same = {
        name
        for name in defs.keys() & theirs.keys()
        if name not in UNIONS and text(name, defs[name]) == text(name, theirs[name])
    }
    while True:  # one that points at a type which differs here is not theirs either
        kept = {name for name in same if names_in(defs[name]) <= same}
        if kept == same:
            return same
        same = kept


def union_by_kind(name: str, node: dict[str, Any], models: dict[str, str]) -> str:
    """The map from each kind to what the property holds, and the union over it."""
    prop = UNIONS[name][0]
    listed = node["properties"]["kind"].get("enum")
    if listed is not None and set(listed) != set(models):
        raise ValueError(f"{name}: the kinds it lists are not those of its map")
    holds = name + prop.title()
    many = "[]" if node["properties"][prop].get("type") == "array" else ""
    table = {
        "properties": {
            kind: {"x-tsType": model_of(ref) + many} for kind, ref in models.items()
        },
        "required": list(models),
    }
    properties = dict(node["properties"])
    properties["kind"] = {**properties["kind"], "x-tsType": "K"}
    properties[prop] = {**properties[prop], "x-tsType": f"{holds}[K]"}
    member = protocol.object_type({**node, "properties": properties}, name, "\t")
    about = protocol.comment(node.get("description", ""), "")
    return (
        f"\n/** What `{prop}` holds for each kind of `{name}`. */\n"
        f"export type {holds} = {protocol.object_type(table, holds)};\n"
        f"\n{about}export type {name} = {{\n\t[K in keyof {holds}]: {member};\n"
        f"}}[keyof {holds}];\n"
    )


def kind_list(name: str, models: dict[str, str]) -> str:
    listed = "".join(f"\t{json.dumps(kind)},\n" for kind in models)
    return (
        f"\n/** The kinds of `{name}` that this file has; a newer service may send others. */\n"
        f"export const {UNIONS[name][2]}: ReadonlySet<string> = new Set([\n{listed}]);\n"
    )


def types_text(schema: dict[str, Any], theirs: dict[str, Any]) -> str:
    defs = {name: any_as_unknown(node) for name, node in schema["$defs"].items()}
    require_tags(defs)
    imported = shared(defs, theirs)
    written = {name: node for name, node in defs.items() if name not in imported}
    maps = {name: schema[key] for name, (_, key, _) in UNIONS.items()}
    used = imported & (
        names_in(written) | {model_of(r) for m in maps.values() for r in m.values()}
    )
    out = [HEADER]
    if used:
        out.append(
            f'\nimport type {{ {", ".join(sorted(used))} }} from "{PROTOCOL_TYPES}";\n'
        )
    for name, node in written.items():
        if name in UNIONS:
            out.append(union_by_kind(name, node, maps[name]))
        else:
            out.append(protocol.declaration(name, node))
    out.extend(kind_list(name, models) for name, models in maps.items())
    return "".join(out)


def outputs() -> dict[Path, str]:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    theirs = json.loads(protocol.SCHEMA_PATH.read_text(encoding="utf-8"))["$defs"]
    return {TYPES_PATH: types_text(schema, theirs)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument(
        "--check", action="store_true", help="write nothing; exit 1 if the file differs"
    )
    args = parser.parse_args(argv)
    return protocol.write_or_check(outputs(), args.check, ROOT, Path(__file__).name)


if __name__ == "__main__":
    sys.exit(main())

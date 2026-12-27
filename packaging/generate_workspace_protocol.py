"""Export the workspace protocol's JSON Schema and TypeScript types, or check them.

    python packaging/generate_workspace_protocol.py           # write both files
    python packaging/generate_workspace_protocol.py --check   # exit 1 if either differs

The Pydantic models in ``src/isd_workspace_protocol/`` are the source (ADR 0003,
section 7). This script writes

* ``src/isd_workspace_protocol/schema/workspace-protocol.schema.json``, their JSON
  Schema, which ships in the wheel for clients in other languages; and
* ``apps/desktop/src/workspace-protocol/types.ts``, generated from that schema.

Both are committed. CI runs ``--check`` and fails when a model changed and the files
were not regenerated, so the desktop's types cannot drift from the service's.

The TypeScript generator handles the part of JSON Schema that Pydantic writes and stops
at any keyword it does not know, instead of guessing a type. It needs no npm package.
``generate_agent_bridge_types.py`` writes the agent bridge's types with it.
"""

import argparse
import difflib
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from isd_workspace_protocol import SCHEMA_FILE, build_schema

SCHEMA_PATH = ROOT / "src/isd_workspace_protocol/schema" / SCHEMA_FILE
TYPES_PATH = ROOT / "apps/desktop/src/workspace-protocol/types.ts"

HEADER = """\
// Generated from src/isd_workspace_protocol/schema/workspace-protocol.schema.json by
// packaging/generate_workspace_protocol.py. Do not edit: change the Pydantic models in
// src/isd_workspace_protocol/ and run that script. CI fails when this file is out of date.
"""

# Keywords that describe a value without changing its TypeScript type.
IGNORED = {
    "$schema",
    "title",
    "default",
    "format",
    "pattern",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
}
PRIMITIVES = {
    "string": "string",
    "integer": "number",
    "number": "number",
    "boolean": "boolean",
    "null": "null",
}


def schema_text() -> str:
    return json.dumps(build_schema(), indent=2, ensure_ascii=False) + "\n"


def comment(text: str, indent: str) -> str:
    """A TSDoc comment holding ``text``, or nothing."""
    # The models' docstrings quote code with reST double backticks; TSDoc uses one.
    lines = text.replace("*/", "* /").replace("``", "`").strip().splitlines()
    if not lines:
        return ""
    if len(lines) == 1:
        return f"{indent}/** {lines[0]} */\n"
    body = "".join(f"{indent} * {line}".rstrip() + "\n" for line in lines)
    return f"{indent}/**\n{body}{indent} */\n"


def literal(value: Any) -> str:
    if not isinstance(value, str | int | float | bool) and value is not None:
        raise ValueError(f"Unsupported constant: {value!r}")
    return json.dumps(value)


# A string that also allows any other string, written so that TypeScript keeps the listed
# literals in its hints (a bare ``string`` would absorb them).
OPEN_STRING = "(string & Record<never, never>)"


def is_literal_strings(node: dict[str, Any]) -> bool:
    return ("enum" in node or "const" in node) and node.get(
        "type", "string"
    ) == "string"


def is_plain_string(node: dict[str, Any]) -> bool:
    return node.get("type") == "string" and not {"enum", "const", "$ref"} & set(node)


def union(parts: list[str]) -> str:
    unique = list(dict.fromkeys(p for p in parts if p != "null"))
    if "null" in parts:
        unique.append("null")
    return " | ".join(unique)


def member(text: str) -> str:
    """``text`` as an operand of ``[]``: unions need parentheses."""
    return f"({text})" if " | " in text else text


def type_of(node: dict[str, Any], where: str, indent: str = "") -> str:
    if "x-tsType" in node:  # a generator says the type itself; no schema of ours has it
        return str(node["x-tsType"])
    unknown = (
        set(node)
        - IGNORED
        - {
            "$ref",
            "anyOf",
            "allOf",
            "oneOf",
            "discriminator",
            "const",
            "enum",
            "type",
            "items",
            "prefixItems",
            "properties",
            "required",
            "additionalProperties",
            "description",
            "deprecated",
        }
    )
    if unknown:
        raise ValueError(f"{where}: unsupported keyword {min(unknown)!r}")
    # A node that is a reference, a union or a constant, and also has the structure of an
    # object or an array, would lose one of the two without this check.
    combined = {"$ref", "allOf", "anyOf", "oneOf"}
    shapes = (combined | {"const", "enum"}) & set(node)
    structure = {"properties", "items", "prefixItems", "additionalProperties"} & set(
        node
    )
    if (
        len(shapes) > 1
        or (shapes and structure)
        or (shapes & combined and "type" in node)
        or ("discriminator" in node and "oneOf" not in node)
    ):
        raise ValueError(
            f"{where}: {sorted(shapes | structure)} together are unsupported"
        )
    if "$ref" in node:
        prefix = "#/$defs/"
        if not node["$ref"].startswith(prefix):
            raise ValueError(f"{where}: unsupported reference {node['$ref']!r}")
        return str(node["$ref"])[len(prefix) :]
    if "allOf" in node:
        if len(node["allOf"]) != 1:
            raise ValueError(f"{where}: allOf with several schemas is unsupported")
        return type_of(node["allOf"][0], where, indent)
    if "anyOf" in node:
        alternatives = node["anyOf"]
        texts = [type_of(n, where, indent) for n in alternatives]
        if any(map(is_literal_strings, alternatives)):
            # A closed set that a reader treats as open: the values the protocol lists, or
            # any other string.
            texts = [
                OPEN_STRING if is_plain_string(n) else t
                for n, t in zip(alternatives, texts, strict=True)
            ]
        return union(texts)
    if "oneOf" in node:
        # What Pydantic writes for models that one of their properties tells apart.
        models = node["oneOf"]
        if "discriminator" not in node or any(set(n) != {"$ref"} for n in models):
            raise ValueError(f"{where}: oneOf is only a union of models with a tag")
        return union([type_of(n, where, indent) for n in models])
    if "const" in node:
        return literal(node["const"])
    if "enum" in node:
        return union([literal(v) for v in node["enum"]])
    kind = node.get("type")
    if kind in PRIMITIVES:
        return PRIMITIVES[kind]
    if kind == "array" and "prefixItems" in node:
        parts = node["prefixItems"]
        fixed = node.get("minItems") == len(parts) == node.get("maxItems")
        if "items" in node or not fixed:
            raise ValueError(f"{where}: prefixItems is only an array of one length")
        return "[" + ", ".join(type_of(n, where, indent) for n in parts) + "]"
    if kind == "array":
        return member(type_of(node["items"], where, indent)) + "[]"
    if kind == "object":
        if "properties" in node:
            return object_type(node, where, indent)
        extra = node.get("additionalProperties", True)
        value = "unknown" if extra is True else type_of(extra, where, indent)
        return f"{{ [key: string]: {value} }}"
    raise ValueError(f"{where}: cannot make a TypeScript type of {node!r}")


def object_type(node: dict[str, Any], where: str, indent: str = "") -> str:
    required = set(node.get("required", []))
    inner = indent + "\t"
    lines = []
    for name, prop in node["properties"].items():
        key = name if name.isidentifier() else json.dumps(name)
        optional = "" if name in required else "?"
        text = type_of(prop, f"{where}.{name}", inner)
        about = prop.get("description", "")
        if prop.get("deprecated"):  # editors strike such a field through
            about = f"{about}\n@deprecated".lstrip("\n")
        lines.append(comment(about, inner) + f"{inner}{key}{optional}: {text};\n")
    if node.get("additionalProperties") not in (None, False):
        raise ValueError(f"{where}: properties with additional properties")
    return "{\n" + "".join(lines) + indent + "}"


def declaration(name: str, node: dict[str, Any]) -> str:
    about = comment(node.get("description", ""), "")
    return f"\n{about}export type {name} = {type_of(node, name)};\n"


def types_text(schema: dict[str, Any]) -> str:
    return HEADER + "".join(declaration(n, node) for n, node in schema["$defs"].items())


def outputs() -> dict[Path, str]:
    text = schema_text()
    return {SCHEMA_PATH: text, TYPES_PATH: types_text(json.loads(text))}


def write_or_check(files: dict[Path, str], check: bool, root: Path, script: str) -> int:
    """Write each file that differs; with ``check``, write nothing and say which do."""
    stale = False
    for path, text in files.items():
        current = path.read_text(encoding="utf-8") if path.exists() else ""
        relative = path.relative_to(root)
        if current == text:
            continue
        stale = True
        if not check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print(f"wrote {relative}")
            continue
        print(f"{relative} is out of date", file=sys.stderr)
        diff = difflib.unified_diff(
            current.splitlines(),
            text.splitlines(),
            "committed",
            "generated",
            lineterm="",
        )
        for line in list(diff)[:40]:
            print(line, file=sys.stderr)
    if stale and check:
        print(f"Run: uv run --no-sync python packaging/{script}", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument(
        "--check", action="store_true", help="write nothing; exit 1 if a file differs"
    )
    args = parser.parse_args(argv)
    return write_or_check(outputs(), args.check, ROOT, Path(__file__).name)


if __name__ == "__main__":
    sys.exit(main())

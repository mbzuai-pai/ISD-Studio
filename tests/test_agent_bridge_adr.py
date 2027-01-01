"""The bridge's models match the interface block of ADR 0002, field for field.

The ADR is accepted and is not edited, so its code block is the specification, with the
method that ADR 0016 adds to the protocol and the types that ADR 0017, ADR 0020 and ADR 0022
add or change: this test reads them all, and fails when a model gains, loses, reorders,
retypes or re-defaults a field, when an alias such as ``EventKind`` changes, or when a method
of ``AgentAdapter`` changes its parameters or its result.
"""

import ast
import re
import textwrap
from pathlib import Path

from isd_agent_bridge import interface

ROOT = Path(__file__).resolve().parents[1]
ADR = ROOT / "docs" / "adr" / "0002-agent-adapter-interface.md"
ADDS = ROOT / "docs" / "adr" / "0016-a-sessions-log-and-run.md"
CHANGES = ROOT / "docs" / "adr" / "0017-answers-and-approvals-for-a-session.md"
NOTED = ROOT / "docs" / "adr" / "0020-a-message-is-noted-before-it-is-handed-over.md"
SKILLS = (
    ROOT / "docs/adr/0022-studios-skills-reach-a-session-from-a-folder-of-its-own.md"
)

# What this module defines that the ADR's block does not.
NOT_IN_ADR = {"BridgeModel"}  # the shared base of every model; see its docstring

Field = tuple[str, str, str | None]  # name, annotation, default
Method = tuple[bool, str, str | None]  # async, parameters, return annotation


def adr_interface_block() -> str:
    text = ADR.read_text(encoding="utf-8")
    _, _, after_heading = text.partition("### 2. The AgentAdapter interface")
    section, _, _ = after_heading.partition("### 3.")
    block = re.search(r"```python\n(.*?)```", section, re.DOTALL)
    assert block is not None, "ADR 0002, section 2, holds the interface as Python"
    return block.group(1)


def is_bodiless(node: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    """A method that is only a signature: its body is ``...``."""
    body = node.body
    return (
        len(body) == 1
        and isinstance(body[0], ast.Expr)
        and isinstance(body[0].value, ast.Constant)
        and body[0].value.value is ...
    )


def definitions(
    source: str,
) -> tuple[dict[str, list[Field]], dict[str, str], dict[str, dict[str, Method]]]:
    """What a module defines at its top level.

    The classes with their annotated fields; the plain assignments (the aliases) with
    their value; and, per class, the methods that are only a signature.
    """
    classes: dict[str, list[Field]] = {}
    aliases: dict[str, str] = {}
    methods: dict[str, dict[str, Method]] = {}
    for node in ast.parse(source).body:
        if isinstance(node, ast.ClassDef):
            classes[node.name] = [
                (
                    item.target.id,
                    ast.unparse(item.annotation),
                    ast.unparse(item.value) if item.value is not None else None,
                )
                for item in node.body
                if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name)
            ]
            methods[node.name] = {
                item.name: (
                    isinstance(item, ast.AsyncFunctionDef),
                    ast.unparse(item.args),
                    ast.unparse(item.returns) if item.returns is not None else None,
                )
                for item in node.body
                if isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef)
                and is_bodiless(item)
            }
        elif isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            if isinstance(target, ast.Name):
                aliases[target.id] = ast.unparse(node.value)
    return classes, aliases, methods


def added_methods() -> dict[str, Method]:
    """What ADR 0016 adds to ``AgentAdapter``."""
    text = ADDS.read_text(encoding="utf-8")
    block = re.search(r"```python\n(.*?)```", text, re.DOTALL)
    assert block is not None, "ADR 0016 holds its method as Python"
    # indented under its point of the decision
    return definitions(textwrap.dedent(block.group(1)))[2]["AgentAdapter"]


def changed_types() -> tuple[dict[str, list[Field]], dict[str, str]]:
    """The classes and aliases that ADR 0017, ADR 0020 and then ADR 0022 add or write
    anew."""
    classes: dict[str, list[Field]] = {}
    aliases: dict[str, str] = {}
    for adr in (CHANGES, NOTED, SKILLS):
        text = adr.read_text(encoding="utf-8")
        block = re.search(r"```python\n(.*?)```", text, re.DOTALL)
        assert block is not None, f"{adr.name} holds its types as Python"
        found_classes, found_aliases, _ = definitions(block.group(1))
        classes |= found_classes
        aliases |= found_aliases
    return classes, aliases


ADR_CLASSES, ADR_ALIASES, ADR_METHODS = definitions(adr_interface_block())
CHANGED_CLASSES, CHANGED_ALIASES = changed_types()
ADR_CLASSES |= CHANGED_CLASSES
ADR_ALIASES |= CHANGED_ALIASES
OUR_CLASSES, OUR_ALIASES, OUR_METHODS = definitions(
    Path(interface.__file__).read_text("utf-8")
)


def test_the_adr_block_was_found() -> None:
    assert {"RuntimeStatus", "Capabilities", "BridgeEvent", "AgentAdapter"} <= set(
        ADR_CLASSES
    )
    assert {"Json", "EventKind", "ApprovalKind", "Attachment"} <= set(ADR_ALIASES)
    assert len(ADR_METHODS["AgentAdapter"]) == 17


def test_every_class_of_the_adr_is_defined_and_nothing_else_but_the_base() -> None:
    assert set(ADR_CLASSES) - set(OUR_CLASSES) == set()
    assert set(OUR_CLASSES) - set(ADR_CLASSES) == NOT_IN_ADR


def test_every_alias_of_the_adr_is_defined_and_no_other_is() -> None:
    assert set(ADR_ALIASES) - set(OUR_ALIASES) == set()
    assert set(OUR_ALIASES) - set(ADR_ALIASES) == set()


def test_the_aliases_are_the_adrs() -> None:
    for name, value in ADR_ALIASES.items():
        assert OUR_ALIASES[name] == value, name


def test_each_models_fields_are_the_adrs_in_name_order_type_and_default() -> None:
    for name, fields in ADR_CLASSES.items():
        assert OUR_CLASSES[name] == fields, name


def test_the_models_that_pydantic_builds_have_those_fields() -> None:
    # What the source says is what the model has: no field is added by a base class
    # or a decorator, and none is lost to a name Pydantic reserves.
    for name, fields in ADR_CLASSES.items():
        cls = getattr(interface, name)
        if hasattr(cls, "model_fields"):
            assert list(cls.model_fields) == [f[0] for f in fields], name


def test_the_adapter_protocol_has_the_adrs_methods_with_the_adrs_signatures() -> None:
    added = added_methods()
    assert list(added) == ["account_identifiers"]
    assert OUR_METHODS["AgentAdapter"] == ADR_METHODS["AgentAdapter"] | added


def test_no_model_declares_a_method_that_is_only_a_signature() -> None:
    # The only bodiless methods are the protocol's.
    assert {name for name, found in OUR_METHODS.items() if found} == {"AgentAdapter"}


def test_no_model_renames_a_field_on_the_wire() -> None:
    # The ADR's field names are the JSON names: no alias and no alias generator.
    for name in ADR_CLASSES:
        cls = getattr(interface, name)
        if not hasattr(cls, "model_fields"):
            continue
        assert cls.model_config.get("alias_generator") is None, name
        for field_name, field in cls.model_fields.items():
            assert field.alias in (None, field_name), (name, field_name)
            assert field.serialization_alias in (None, field_name), (name, field_name)

"""The harness itself: it sees every form it names, and the redactor removes."""

import base64
import hashlib
import json
import logging
import sys
from collections.abc import Callable
from pathlib import Path
from urllib.parse import quote

import pytest
from leaks import Canary, assert_absent, found

from isd_agent_bridge.redact import REMOVED, RedactingFilter, Redactor

ENCODINGS: dict[str, Callable[[str], str]] = {
    "as it is": lambda v: v,
    "JSON": lambda v: json.dumps({"header": v}),
    "URL": lambda v: "?k=" + quote(v, safe=""),
    "base64": lambda v: base64.b64encode(f"user:{v}".encode()).decode(),
    "base64 at another place": lambda v: base64.b64encode(f"ab{v}cd".encode()).decode(),
    "base64 for URLs": lambda v: base64.urlsafe_b64encode(f"x{v}".encode()).decode(),
    "hex": lambda v: v.encode().hex(),
    "SHA-256": lambda v: hashlib.sha256(v.encode()).hexdigest(),
}


@pytest.mark.parametrize("form", ENCODINGS)
@pytest.mark.parametrize("kind", ["secret", "token", "key"])
def test_the_harness_sees_each_form(kind: str, form: str) -> None:
    canary = Canary(kind)  # type: ignore[arg-type]
    said = f"before {ENCODINGS[form](canary.value)} after"
    assert found([canary], text=said)
    assert not found([Canary(kind)], text=said)  # type: ignore[arg-type]


def test_the_harness_reads_every_kind_of_surface(tmp_path: Path) -> None:
    canary = Canary("key")
    (tmp_path / "deep").mkdir()
    (tmp_path / "deep" / "data.sqlite3-wal").write_bytes(b"\0" + canary.value.encode())
    record = logging.LogRecord("x", 20, "f", 1, "sent %s", (canary.value,), None)
    try:
        raise ValueError(canary.value)
    except ValueError as error:
        raised = error
        traced = logging.LogRecord("x", 40, "f", 1, "failed", (), sys.exc_info())
    (tmp_path / "names").mkdir()
    (tmp_path / "names" / canary.value).write_bytes(b"")
    extra = logging.LogRecord("x", 20, "f", 1, "sent", (), None)
    extra.__dict__["header"] = canary.value
    stacked = logging.LogRecord("x", 20, "f", 1, "sent", (), None)
    stacked.stack_info = f"Stack:\n  {canary.value}"
    try:
        raise RuntimeError("could not send") from ValueError(canary.value)
    except RuntimeError as error:
        caused = error  # the value is in what caused it, not in what it says
        traced_cause = logging.LogRecord("x", 40, "f", 1, "no", (), sys.exc_info())
    for surface in (
        tmp_path / "deep",
        tmp_path / "names",
        record,
        traced,
        raised,
        caused,
        traced_cause,
        extra,
        stacked,
        bytearray(canary.value.encode()),
        memoryview(canary.value.encode()),
        {"argv": ["a", canary.value]},
        {canary.value: ""},
        [b"nothing", [canary.value]],
    ):
        assert found([canary], surface=surface), type(surface)
    with pytest.raises(FileNotFoundError):
        found([canary], surface=tmp_path / "missing")
    with pytest.raises(AssertionError) as failure:
        assert_absent([canary], outputs=record)
    assert canary.value not in str(failure.value) + repr(canary)
    assert "outputs (log record of x): key, as it is" in str(failure.value)


def test_the_harness_reads_a_records_stack_as_it_is() -> None:
    # a record's attributes are read as ``repr`` shows them, which escapes a quote
    awkward = Canary("key", "CANARY \"double\" and 'single'")
    stacked = logging.LogRecord("x", 20, "f", 1, "sent", (), None)
    stacked.stack_info = f"Stack:\n  {awkward.value}"
    assert found([awkward], record=stacked) == [
        "record (log record of x): key, as it is"
    ]


def test_the_harness_sees_a_value_that_an_encoding_escapes() -> None:
    awkward = Canary("key", 'CANARY "quoted"\\and/slashed')
    for form, said in (
        ("JSON", json.dumps({"header": awkward.value})),
        ("URL", "?k=" + quote(awkward.value, safe="")),
    ):
        assert found([awkward], text=said) == [f"text (text): key, {form}"]


def test_the_redactor_removes_known_values_from_data_and_from_json_in_text() -> None:
    awkward = 'CANARY-"quoted"\\and/slashed'
    redact = Redactor([awkward, "short"])
    said = redact({"a": [f"is {awkward}", ("short",)], awkward: 3, "b": None})
    assert said == {"a": [f"is {REMOVED}", ["short"]], REMOVED: 3, "b": None}
    assert redact.text(json.dumps({"k": awkward})) == f'{{"k": "{REMOVED}"}}'
    assert redact.text("sk-abcdefghijklmnopqrstuvwx") != REMOVED  # no shapes asked for
    assert Redactor(shapes=True).text("sk-abcdefghijklmnopqrstuvwx") == REMOVED


def test_the_longer_of_two_values_is_removed_whole() -> None:
    redact = Redactor(["abcdefgh"])
    redact.add("abcdefgh-and-more")
    assert redact.text("x abcdefgh-and-more y abcdefgh z") == (
        f"x {REMOVED} y {REMOVED} z"
    )


def test_no_part_of_a_value_is_kept_where_text_was_left_out() -> None:
    redact = Redactor(["CANARY-0123456789"])
    assert redact.before_a_gap("say CANARY-0123") == "say "
    assert redact.before_a_gap("say C") == "say "
    assert redact.after_a_gap("456789 said") == " said"
    # a whole one stays, to be removed as anywhere else
    whole = "CANARY-0123456789"
    assert redact.before_a_gap(f"say {whole}") == f"say {whole}"
    assert redact.after_a_gap(f"{whole} said") == f"{whole} said"
    # but not one of which leaving out a part would leave the rest
    again = Redactor(["abcdefabc"])
    assert again.before_a_gap("x abcdefabc") == "x "
    assert again.after_a_gap("abcdefabc x") == " x"
    assert Redactor().before_a_gap("say") == "say"


def test_a_filter_cleans_what_a_record_already_holds() -> None:
    canary = Canary("secret")
    record = logging.LogRecord("x", 40, "f", 1, "failed", (), None)
    record.exc_text = f"Traceback: {canary.value}"
    record.stack_info = f"Stack:\n  {canary.value}"
    assert RedactingFilter(Redactor([canary.value])).filter(record)
    assert_absent([canary], record=record)
    assert record.exc_text == f"Traceback: {REMOVED}"


def test_what_a_handler_writes_holds_no_known_value() -> None:
    canary = Canary("secret")
    redact = Redactor([canary.value])
    written: list[str] = []

    class Collect(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            written.append(self.format(record))

    handler = Collect()
    handler.addFilter(RedactingFilter(redact))
    log = logging.getLogger("tests.leaks")
    log.addHandler(handler)
    log.propagate = False

    class Holder:
        def __str__(self) -> str:
            return canary.value

    try:
        log.warning("header %s for %d", canary.value, 7)
        log.warning("held %s", Holder())
        log.warning(f"already in the text: {canary.value}")
        log.warning("%(k)s", {"k": canary.value})
        log.warning("a stack", stack_info=True, extra={})
        try:
            raise RuntimeError(f"refused {canary.value}")
        except RuntimeError:
            log.exception("it failed")
        log.warning("too few %s %s", canary.value)  # noqa: PLE1206 - meant: it cannot be
        log.warning("plain %s", 1)
    finally:
        log.removeHandler(handler)
    assert_absent([canary], written=written)
    assert written[0] == f"header {REMOVED} for 7"
    assert written[1] == f"held {REMOVED}"
    assert "RuntimeError: refused <secret>" in written[5]
    assert written[6] == "A log record could not be written."
    assert written[7] == "plain 1"

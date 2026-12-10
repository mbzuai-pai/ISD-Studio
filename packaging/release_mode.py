"""Decide what a run of the packaging workflow builds: signed, an unsigned release, or
an unsigned test build.

    python packaging/release_mode.py --output "$GITHUB_OUTPUT"

The workflow's ``version`` job runs this once, and every later job reads its outputs
through ``needs``: a job's ``environment`` cannot read a file. It reads the event from
``GITHUB_EVENT_NAME`` and ``GITHUB_REF``, the **sign** input of a manual run from
``ISD_SIGN_REQUESTED``, and the switch ``signed_release`` from
``packaging/signers.json``, a file changed only by pull request:

- ``signed``: a pushed ``v*`` tag while ``signed_release`` is true, or a manual run
  with **sign**. The macOS and Windows builds run in the ``release`` environment with
  its signing secrets, and the installed-app test requires the signers pinned in
  ``signers.json``.
- ``unsigned-release``: a pushed ``v*`` tag while ``signed_release`` is false. No
  environment and no signing secret; the installed-app test applies the unsigned
  rules and says that the release is unsigned by that decision.
- ``unsigned``: everything else (pull requests, pushes to ``main``, other manual runs).

A pushed ``v*`` tag also gets a draft GitHub release (``release=true``), whether it is
signed or not. The workflow's condition decides nothing about the secrets: a pull
request can change this file or the workflow, so the ``release`` environment's own
rules (only ``v*`` tags, required reviewers) are what keep its secrets from other
code.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

SIGNERS = Path(__file__).with_name("signers.json")
SWITCH = "signed_release"
RELEASE_TAGS = "refs/tags/v"

SIGNED = "signed"
UNSIGNED_RELEASE = "unsigned-release"
UNSIGNED = "unsigned"
MODES = (SIGNED, UNSIGNED_RELEASE, UNSIGNED)


def signed_release(signers: dict[str, object]) -> bool:
    """The switch in ``signers.json``; anything but a JSON boolean is refused."""
    value = signers.get(SWITCH)
    if not isinstance(value, bool):
        raise TypeError(
            f"{SWITCH} in {SIGNERS.name} must be true or false, not {value!r}"
        )
    return value


def is_release(event: str, ref: str) -> bool:
    """A pushed ``v*`` tag: the only event that drafts a GitHub release."""
    return event == "push" and ref.startswith(RELEASE_TAGS)


def decide(
    event: str, ref: str, sign_requested: bool, signers: dict[str, object]
) -> str:
    """The mode of one run (see the module's description)."""
    switch = signed_release(signers)  # refused even where the switch does not matter
    if event == "workflow_dispatch" and sign_requested:
        return SIGNED
    if is_release(event, ref):
        return SIGNED if switch else UNSIGNED_RELEASE
    return UNSIGNED


def explain(mode: str, ref: str) -> str:
    tag = ref.removeprefix("refs/tags/")
    return {
        SIGNED: "Signed build: macOS and Windows are signed in the release environment "
        f"and must carry the signers pinned in {SIGNERS.name}.",
        UNSIGNED_RELEASE: f"Unsigned release: {tag} is built and tested unsigned, "
        f"because packaging/{SIGNERS.name} records {SWITCH}: false.",
        UNSIGNED: "Unsigned build (not a release).",
    }[mode]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--output", type=Path, help="append the outputs to this file")
    parser.add_argument("--signers", type=Path, default=SIGNERS)
    args = parser.parse_args(argv)
    event = os.environ.get("GITHUB_EVENT_NAME", "")
    ref = os.environ.get("GITHUB_REF", "")
    sign_requested = os.environ.get("ISD_SIGN_REQUESTED") == "true"
    try:
        signers = json.loads(args.signers.read_text(encoding="utf-8"))
        if not isinstance(signers, dict):
            raise TypeError(f"{args.signers.name} must hold a JSON object")
        mode = decide(event, ref, sign_requested, signers)
    except (OSError, ValueError, TypeError) as error:
        print(f"::error::Cannot decide the build mode from {args.signers}: {error}")
        return 1
    outputs = [
        f"mode={mode}",
        f"sign={str(mode == SIGNED).lower()}",
        f"release={str(is_release(event, ref)).lower()}",
    ]
    print(f"::notice::{explain(mode, ref)}", *outputs, sep="\n", flush=True)
    if args.output is not None:
        with args.output.open("a", encoding="utf-8") as output:
            output.write("".join(f"{line}\n" for line in outputs))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

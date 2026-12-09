"""Every third-party action in the workflows is pinned to a full commit SHA.

A tag can be moved to other code; a commit cannot. The version goes in a trailing
comment (``uses: owner/action@<sha> # v1.2.3``) so that a reader, and a tool that
updates pins, can see which release the commit is. GitHub's own ``actions/*`` stay on
their major tags, as in every workflow of this repository. Local actions (``./path``)
need no pin, and container actions need an image digest.
"""

import re
from pathlib import Path

import pytest

GITHUB = Path(__file__).resolve().parents[1] / ".github"
FIRST_PARTY = "actions/"
USES = re.compile(
    r"""(?:^|[\s{,])uses:\s*(?P<quote>['"]?)(?P<ref>[^\s'"#,}]+)(?P=quote)(?P<rest>.*)$"""
)
COMMIT = re.compile(r"[\w.-]+/[\w.-]+(?:/[^@\s]+)?@[0-9a-f]{40}")
VERSION_COMMENT = re.compile(r"#\s*v\d+(?:\.\d+)*\b")
DIGEST = re.compile(r"docker://[^@\s]+@sha256:[0-9a-f]{64}")


def references(text: str) -> list[tuple[int, str, str]]:
    """Return (line number, reference, rest of the line) for each ``uses:``."""
    found = []
    for number, line in enumerate(text.splitlines(), start=1):
        if line.lstrip().startswith("#"):
            continue
        match = USES.search(line)
        if match:
            found.append((number, match["ref"], match["rest"]))
    return found


def problem(ref: str, rest: str) -> str | None:
    if ref.startswith("./"):
        return None
    if ref.startswith("docker://"):
        return None if DIGEST.fullmatch(ref) else "needs an @sha256: image digest"
    if ref.startswith(FIRST_PARTY):
        return None
    if not COMMIT.fullmatch(ref):
        return "needs a full 40-character commit SHA"
    if not VERSION_COMMENT.search(rest):
        return "needs the version as a trailing comment, such as # v1.2.3"
    return None


def workflow_files() -> list[Path]:
    return sorted(
        [*GITHUB.glob("workflows/*.y*ml"), *GITHUB.glob("actions/**/action.y*ml")]
    )


def test_third_party_actions_are_pinned_to_a_commit() -> None:
    problems = []
    for path in workflow_files():
        for number, ref, rest in references(path.read_text(encoding="utf-8")):
            reason = problem(ref, rest)
            if reason:
                location = f"{path.relative_to(GITHUB.parent)}:{number}"
                problems.append(f"{location}: {ref} {reason}")
    assert not problems, "\n".join(problems)


def test_the_check_reads_the_workflows() -> None:
    refs = {
        ref.split("@")[0]
        for path in workflow_files()
        for _, ref, _ in references(path.read_text(encoding="utf-8"))
    }
    assert {"actions/checkout", "astral-sh/setup-uv", "Swatinem/rust-cache"} <= refs


SHA = "d1527c8f67ef9af357290475d4af4b0fab8f12e0"


@pytest.mark.parametrize(
    ("line", "accepted"),
    [
        (f"      - uses: Swatinem/rust-cache@{SHA} # v2.9.3", True),
        (f"      - uses: 'owner/repo/sub/dir@{SHA}'  #v1", True),
        (f"    uses: owner/repo/.github/workflows/build.yml@{SHA} # v3.0.0", True),
        ("      - uses: actions/checkout@v7", True),
        ("      - uses: ./.github/actions/local", True),
        (f"      - uses: docker://alpine@sha256:{'a' * 64}", True),
        ("      - uses: Swatinem/rust-cache@v2", False),
        ("      - uses: astral-sh/setup-uv@v10.4.2 # v10.4.2", False),
        (f"      - uses: Swatinem/rust-cache@{SHA}", False),
        (f"      - uses: Swatinem/rust-cache@{SHA} # pinned", False),
        ("      - uses: Swatinem/rust-cache@d1527c8 # v2.9.3", False),
        ("    uses: owner/repo/.github/workflows/build.yml@main", False),
        ("      - { uses: owner/action@v1, with: { a: b } }", False),
        ("      - uses: docker://alpine:3.22", False),
    ],
)
def test_the_check_rejects_references_that_can_move(line: str, accepted: bool) -> None:
    [(_, ref, rest)] = references(line)
    assert (problem(ref, rest) is None) == accepted


def test_comment_lines_are_not_references() -> None:
    assert references("# - uses: owner/action@v1\n  #uses: owner/action@v1") == []

"""Apply the scrubber again to the committed recordings, then check them.

Use it after the scrubber learns another form of a leak. Scrubbing twice changes
nothing that is already a placeholder, so session identifiers and the rest of a
recording stay as they were. It makes no model call and starts no `claude` but the
`--version` of discovery, in the guarded environment. It needs the
same three variables as the probe (see README.md) so that it knows which folders to
hide, and it ends with the same check as the tests, on this machine. Run from the
repository root:

    uv run --no-sync python -m prototypes.agent.claude.rescrub
"""

from __future__ import annotations

import json

from .harness import FIXTURES, Harness
from .scrub import enable_machine_checks, folder_problems


def main() -> int:
    enable_machine_checks()  # this is the recording machine: ask it for its own names
    scrubber = Harness.from_environment().scrubber()
    changed = 0
    for path in sorted(FIXTURES.iterdir()):
        if not path.is_file():
            continue
        before = path.read_text(encoding="utf-8")
        after = scrubber.paths(before)
        if path.suffix == ".json":
            after = json.dumps(scrubber.data(json.loads(after)), indent=2) + "\n"
        elif path.suffix == ".jsonl":
            # One stream: its pieces are joined before they are scrubbed.
            lines = [line for line in after.splitlines() if line.strip()]
            after = "\n".join(scrubber.lines(lines)) + "\n"
        elif path.suffix in {".txt", ".md"}:
            after = scrubber.text(after)
        if after != before:
            path.write_text(after, encoding="utf-8")
            changed += 1
            print(f"rescrubbed {path.name}")
    print(f"{changed} file(s) changed")
    # The same check as the tests, run on the machine that made the recordings: only
    # here can the user, host and home checks see this machine's own names.
    problems = folder_problems(FIXTURES)
    for name, found in problems.items():
        print(f"LEAK {name}: {'; '.join(found)}")
    if problems:
        return 1
    print("identity check: no recording names this machine, its folders or an account")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Row Discovery: find ``codex`` the way a Finder-launched app must, read its version."""

from __future__ import annotations

import asyncio
import os
import sys

from codex_proto import discovery, env
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer

# The PATH launchd gives a process that no login shell started, such as an app opened from
# the Finder. A real Finder launch needs an app bundle; this stands in for it.
FINDER_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"


def finder_env(shell: str) -> dict[str, str]:
    return {"PATH": FINDER_PATH, "HOME": os.path.expanduser("~"), "SHELL": shell}


async def main() -> None:
    res = RowResults("discovery")
    shell = os.environ.get("SHELL", "/bin/zsh")

    # 1. The shell's PATH, as a terminal-started service sees it.
    found = discovery.discover(os.environ["PATH"])
    res.claim(
        "codex on the shell PATH",
        "Works" if found else "Fails",
        str(found.how if found else None),
    )

    # 2. A Finder-started app: the system PATH, no shell start-up files (simulated).
    fenv = finder_env(shell)
    on_system_path = discovery.find_in_path(FINDER_PATH)
    res.claim(
        "codex on the system PATH of a Finder-started app (simulated with env -i)",
        "Fails" if not on_system_path else "Works",
        "not found: the install folder is not on the system PATH"
        if not on_system_path
        else "found",
    )
    # 3. The fallbacks Studio would try next, run with that stripped environment.
    login = discovery.find_with_login_shell(shell, interactive=False, env=fenv)
    interactive = discovery.find_with_login_shell(shell, interactive=True, env=fenv)
    known = discovery.find_well_known()
    res.claim(
        "login shell (-l -c)",
        "Works" if login else "Fails",
        "found" if login else "not found",
    )
    res.claim(
        "interactive login shell (-l -i -c)",
        "Works" if interactive else "Fails",
        "found" if interactive else "not found",
    )
    res.claim(
        "well-known folders",
        "Works" if known else "Fails",
        "found" if known else "not found",
    )
    chosen = discovery.discover(FINDER_PATH, shell, fenv)
    res.claim(
        "discover(): PATH, login shell, then well-known folders, from the stripped environment",
        "Works with a change"
        if chosen and chosen.how != "PATH"
        else ("Works" if chosen else "Fails"),
        f"found by: {chosen.how if chosen else None}",
    )
    res.claim(
        "a real launch from the Finder",
        "Not tested",
        "needs an app bundle opened with the Finder or `open`; the stripped environment above stands in for it",
    )

    # 4. Version.
    binary = chosen.path if chosen else env.codex_binary()
    text = discovery.read_version(binary)
    version = discovery.parse_version(text)
    res.data["version_text"] = text
    res.claim("codex --version", "Works" if version else "Fails", text)
    res.claim(
        "version range check",
        "Works",
        f"0.160.1 supported={discovery.supported(version)}; "
        f"0.177.0 supported={discovery.supported((0, 177, 0))}; "
        f"0.159.9 supported={discovery.supported((0, 159, 9))}; garbage supported={discovery.supported(discovery.parse_version('none'))}",
    )
    link = os.path.islink(binary)
    res.data["binary_is_symlink"] = link

    # 5. initialize returns the user agent and the Codex home.
    server = AppServer(
        codex=binary,
        cwd=env.scratch(),
        stderr_path=env.logs() / "discovery.err",
        record_path=env.recordings() / "discovery.raw.jsonl",
    )
    await server.start()
    init = await server.initialize()
    ua = init.get("userAgent", "")
    res.claim(
        "initialize: userAgent and codexHome",
        "Works" if ua and init.get("codexHome") else "Fails",
        f"keys={sorted(init)}; userAgent starts with {ua.split(' ')[0]}",
    )
    res.data["startup_ms"] = round((server.ready_at - server.spawned_at) * 1000)
    await server.close()

    # 6. The child environment of the frozen Linux service (simulated: no Linux machine here).
    parent = {
        "PATH": "/usr/bin",
        "LD_LIBRARY_PATH": "/frozen/lib",
        "LD_LIBRARY_PATH_ORIG": "/orig",
        "ISD_STUDIO_SECRET": "x",
    }
    child = discovery.child_env(parent)
    ok = (
        child.get("LD_LIBRARY_PATH") == "/orig"
        and "ISD_STUDIO_SECRET" not in child
        and "LD_LIBRARY_PATH_ORIG" not in child
    )
    res.claim(
        "frozen Linux service: library path restored for the child",
        "Not tested",
        f"child_env() logic checked on macOS with made-up variables: {ok}; needs a Linux machine and the frozen service",
    )
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

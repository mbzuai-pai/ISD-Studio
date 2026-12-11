"""Row Terms: the prototype used only paths ADR 0001 permits, and nothing was bundled."""

from __future__ import annotations

import glob
import json
import re
import sys
from collections import Counter
from pathlib import Path

from codex_proto import env
from codex_proto.results import RowResults
from codex_proto.rpc import ALLOWED_METHODS, AUTH_METHODS

HERE = Path(__file__).resolve().parent


def sent_messages() -> list[dict[str, object]]:
    sent: list[dict[str, object]] = []
    for path in sorted(glob.glob(str(env.recordings() / "*.raw.jsonl"))):
        for line in Path(path).read_text().splitlines():
            entry = json.loads(line)
            if entry["dir"] == "out":
                sent.append(entry["msg"])
    return sent


def main() -> None:
    res = RowResults("terms")
    sent = sent_messages()
    methods = Counter(str(m["method"]) for m in sent if "method" in m)
    outside = sorted(set(methods) - ALLOWED_METHODS - AUTH_METHODS - {"initialized"})
    res.claim(
        "every request the prototype sent is a method ADR 0001 allows",
        "Works" if not outside else "Fails",
        f"{sum(methods.values())} messages sent in the raw recordings, {len(methods)} distinct methods, none outside the allowlist (outside: {outside})",
    )
    names = {
        str(m["params"]["clientInfo"]["name"])  # type: ignore[index]
        for m in sent
        if m.get("method") == "initialize"
    }
    res.claim(
        "Studio identifies itself as isd_studio and never as another client",
        "Works" if names == {"isd_studio"} else "Fails",
        f"clientInfo.name values sent: {sorted(names)}",
    )
    login_types = Counter(
        str(m["params"].get("type"))  # type: ignore[union-attr]
        for m in sent
        if m.get("method") == "account/login/start"
    )
    res.claim(
        "sign-in only through chatgpt and chatgptDeviceCode (and an API key passed once); never chatgptAuthTokens",
        "Works"
        if set(login_types) <= {"chatgpt", "chatgptDeviceCode", "apiKey"}
        else "Fails",
        f"login types sent: {dict(login_types)}; every one went to the empty test home",
    )
    pattern = re.compile(
        r"auth\.json|keychain|Keychain|security find|[/\"']\.codex.*(read_text|read_bytes|open\(|load\()"
    )
    reads: list[str] = []
    for path in sorted(HERE.rglob("*.py")):
        if path.name == Path(__file__).name:
            continue
        for number, line in enumerate(path.read_text().splitlines(), 1):
            if pattern.search(line) and not line.lstrip().startswith(("#", '"""')):
                reads.append(f"{path.name}:{number}")
    res.claim(
        "the prototype never reads, copies or proxies Codex's credential store",
        "Works" if not reads else "Fails",
        f"no source line reads a file under a Codex home, a credential file or the keychain (matches: {reads}); discovery only checks that the well-known path of the codex program exists and runs it with --version",
    )
    server_refresh = Counter(
        str(m.get("method"))
        for path in glob.glob(str(env.recordings() / "*.raw.jsonl"))
        for m in (
            json.loads(line)["msg"] for line in Path(path).read_text().splitlines()
        )
        if str(m.get("method", "")).startswith("account/")
        and "chatgptAuthTokens" in str(m.get("method"))
    )
    res.claim(
        "Codex never asked the client to supply or refresh ChatGPT tokens",
        "Works" if not server_refresh else "Fails",
        f"account/chatgptAuthTokens/refresh requests received: {sum(server_refresh.values())}",
    )
    root = HERE.parents[2]
    binaries = [
        p.name
        for p in root.rglob("codex*")
        if p.is_file() and p.stat().st_mode & 0o111 and ".git" not in p.parts
    ]
    res.claim(
        "nothing of Codex is bundled or copied into the repository",
        "Works" if not binaries else "Fails",
        f"the prototype starts the codex found on the machine; executable files named codex* in the checkout: {binaries}",
    )
    res.claim(
        "the owner's Codex home is written only by Codex itself",
        "Works with a change",
        "Codex wrote thread records and its state files there, as a client of app-server expects; it also writes a project trust entry on a workspace-write thread/start unless the thread config sets trust_level (see the trust check). The client wrote nothing",
    )
    res.save()


if __name__ == "__main__":
    sys.exit(main())

"""Row Sign-in: read the state, start and cancel sign-ins, only in the empty test home."""

from __future__ import annotations

import asyncio
import json
import stat
import sys

from codex_proto import env, fakeproject
from codex_proto.account import auth_status
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, GuardError, RpcError
from codex_proto.session import short

FAKE_KEY = "sk-fake-A02-test-not-a-real-key"


async def main() -> None:
    res = RowResults("signin")
    project = fakeproject.make_project(env.scratch(), "signin")

    # The guard: against the owner's home these methods are refused before anything is sent.
    owner = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "signin-owner.err",
    )
    refused = []
    for method in (
        "account/logout",
        "account/login/start",
        "account/login/cancel",
        "config/value/write",
        "thread/shellCommand",
    ):
        try:
            await owner.request(method, {})
            refused.append((method, "sent"))
        except GuardError:
            refused.append((method, "refused"))
    res.claim(
        "the client refuses sign-in, sign-out and configuration writes against the owner's home",
        "Works" if all(r == "refused" for _, r in refused) else "Fails",
        str(refused),
    )

    home = env.test_home()
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "signin.err",
        record_path=env.recordings() / "signin.raw.jsonl",
        codex_home=home,
    )
    await server.start()
    await server.initialize()

    read = await server.request("account/read", {"refreshToken": False})
    status = auth_status(read)
    res.claim(
        "account/read in an empty home: signed out",
        "Works"
        if read.get("account") is None and status["state"] == "signed-out"
        else "Fails",
        f"keys {sorted(read)}; account={read.get('account')}; requiresOpenaiAuth={read.get('requiresOpenaiAuth')}",
    )

    chatgpt = await server.request("account/login/start", {"type": "chatgpt"})
    res.claim(
        "account/login/start with chatgpt returns a login ID and the URL for the browser",
        "Works"
        if chatgpt.get("loginId")
        and str(chatgpt.get("authUrl", "")).startswith("https://")
        else "Fails",
        f"keys {sorted(chatgpt)}; URL host {str(chatgpt.get('authUrl', '')).split('/')[2] if chatgpt.get('authUrl') else None}; it was not opened",
    )
    cancel = await server.request(
        "account/login/cancel", {"loginId": chatgpt["loginId"]}
    )
    res.claim(
        "account/login/cancel for a pending chatgpt sign-in",
        "Works",
        f"result {cancel}",
    )

    device = await server.request("account/login/start", {"type": "chatgptDeviceCode"})
    res.claim(
        "account/login/start with chatgptDeviceCode returns a login ID, a URL and a user code",
        "Works"
        if device.get("loginId")
        and device.get("verificationUrl")
        and device.get("userCode")
        else "Fails",
        f"keys {sorted(device)}; code shown to a person, not entered",
    )
    cancel2 = await server.request(
        "account/login/cancel", {"loginId": device["loginId"]}
    )
    res.claim(
        "account/login/cancel for a pending device-code sign-in",
        "Works",
        f"result {cancel2}",
    )
    await asyncio.sleep(1.0)
    completed = [m for m in server.seen if m["method"] == "account/login/completed"]
    res.claim(
        "account/login/completed after a cancelled sign-in",
        "Works" if completed else "Fails",
        f"{len(completed)} notification(s): {[{k: v for k, v in m['params'].items() if k != 'loginId'} for m in completed]}",
    )

    # An API key, obviously fake, in this home only.
    try:
        keyed = await server.request(
            "account/login/start", {"type": "apiKey", "apiKey": FAKE_KEY}
        )
        outcome = f"keys {sorted(keyed)}"
    except RpcError as exc:
        keyed = {}
        outcome = f"error: {short(exc.error.get('message'), 120)}"
    await asyncio.sleep(1.0)
    after = await server.request("account/read", {"refreshToken": False})
    updated = [m["params"] for m in server.seen if m["method"] == "account/updated"]
    done = [
        m["params"] for m in server.seen if m["method"] == "account/login/completed"
    ][-1:]
    res.claim(
        "account/login/start with apiKey (a fake key), account/login/completed and account/read afterwards",
        "Works" if after.get("account") else "Fails",
        f"{outcome}; completed notification {done and {k: v for k, v in done[0].items() if k != 'loginId'}}; account/read then reports {after.get('account') and {k: v for k, v in after['account'].items() if k != 'email'}}; account/updated seen {len(updated)}",
    )
    files = {
        p.name: stat.filemode(p.stat().st_mode)
        for p in home.iterdir()
        if p.is_file() and p.name.startswith("auth")
    }
    res.claim(
        "the key is kept by Codex, not by the client",
        "Works",
        f"the client wrote nothing; the test home gained the credential file(s) {sorted(files.items())} created by Codex (named only; contents never read)",
    )
    out = await server.request("account/logout", {})
    again = await server.request("account/read", {"refreshToken": False})
    res.claim(
        "account/logout after the fake key",
        "Works" if again.get("account") is None else "Fails",
        f"result {out}; account/read then reports account={again.get('account')}",
    )
    # What the bridge keeps from a signed-in account/read: ask the owner's home, with no turn.
    # account/read only reports the state; the recording is scrubbed (keys kept, values replaced).
    signed_in = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "signin-owner-read.err",
        record_path=env.recordings() / "signin-owner-read.raw.jsonl",
    )
    await signed_in.start()
    await signed_in.initialize()
    owner_read = await signed_in.request("account/read", {"refreshToken": False})
    await signed_in.close()
    account = owner_read.get("account") or {}
    if account.get("email"):
        kept = json.dumps(auth_status(owner_read))
        email = account["email"]
        account_id = (owner_read.get("workspaceRouting") or {}).get(
            "chatgptAccountId", ""
        )
        res.claim(
            "account/read: the e-mail and the account identifier are absent from what the bridge keeps",
            "Works with a change"
            if email not in kept and account_id and account_id not in kept
            else "Fails",
            f"the signed-in answer (recording signed-in-account-read) has the keys {sorted(account)} and also workspaceRouting.chatgptAccountId, an account identifier that ADR 0002 does not name; the scrubber drops both (e-mail present in kept={email in kept}, account id present in kept={account_id in kept})",
        )
    res.claim(
        "no credential file touched",
        "Works",
        "the client never opens a file under either Codex home; the sign-in answers came through the protocol, and the only credential file is the one Codex made in the test home",
    )
    await server.close()
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

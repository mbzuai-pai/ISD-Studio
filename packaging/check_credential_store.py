"""Ask the frozen service what it says of the system's store, so that a build that lost
a binding is caught. For the store's steps of the packaging jobs only; everywhere else the
packaging scripts run with ISD_STUDIO_CREDENTIAL_STORE=none.

    python packaging/check_credential_store.py PATH/isd-runtime ready|unavailable
"""

import json
import os
import secrets
import subprocess
import sys
import tempfile
import urllib.request

import os_keychain_guard as guard


def ask(command: list[str], env: dict[str, str]) -> dict[str, object]:
    """``GET /credentials`` of a service started with ``command`` as the desktop starts
    it, with secrets of this script's own."""
    service_secret, own = secrets.token_hex(32), secrets.token_hex(32)
    with subprocess.Popen(
        [*command, "--desktop"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as process:
        assert process.stdin is not None and process.stdout is not None
        try:
            process.stdin.write(f"{service_secret}\n{own}\n".encode())
            process.stdin.flush()
            port = int(process.stdout.readline())
            request = urllib.request.Request(
                f"http://127.0.0.1:{port}/credentials",
                headers={"Authorization": f"Bearer {own}"},
            )
            direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with direct.open(request, timeout=60) as response:
                told: dict[str, object] = json.load(response)
                return told
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()


def main(arguments: list[str]) -> None:
    binary, expected = arguments
    if reason := guard.refusal(os.environ, sys.platform):
        raise SystemExit(reason)
    with tempfile.TemporaryDirectory() as data:
        env = {**os.environ, "ISD_STUDIO_DATA_DIR": data, "ISD_STUDIO_PORT": "0"}
        env.pop("ISD_STUDIO_CREDENTIAL_STORE", None)
        told = ask([binary], env)
    print(json.dumps(told))
    if told.get("state") != expected:
        raise SystemExit(f"Expected the state {expected}.")


if __name__ == "__main__":
    main(sys.argv[1:])

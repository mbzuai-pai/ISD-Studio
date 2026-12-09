"""Close the desktop's stdin while a provider process is servicing an HTTP request."""

import socket
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def test_runtime_eof_reaps_active_provider(tmp_path: Path, launch_secret: str) -> None:
    secret = launch_secret
    port_file = tmp_path / "provider-port"
    worker = tmp_path / "slow.py"
    worker.write_text(
        "import socket, time\nfrom pathlib import Path\n"
        "s = socket.socket()\ns.bind(('127.0.0.1', 0))\ns.listen()\n"
        f"Path({str(port_file)!r}).write_text(str(s.getsockname()[1]))\n"
        "time.sleep(20)\n"
    )
    start = (
        "import sys\nfrom pathlib import Path\n"
        "from isd_studio import runtime\n"
        "runtime.riboloop.ready = lambda root: True\n"
        "runtime.riboloop.python_path = lambda root: Path(sys.executable)\n"
        f"runtime.riboloop.WORKER = Path({str(worker)!r})\n"
        "runtime.main()"
    )

    def predict(port: int) -> int:
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/predictions",
            data=b'{"sequence":"ACGU"}',
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {secret}",
            },
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=12) as response:
                return int(response.status)
        except urllib.error.HTTPError as error:
            return error.code

    with (
        subprocess.Popen(
            [sys.executable, "-c", start],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        ) as app,
        ThreadPoolExecutor(2) as pool,
    ):
        assert app.stdin is not None and app.stdout is not None
        try:
            app.stdin.write(secret + "\n")
            app.stdin.flush()
            port = int(pool.submit(app.stdout.readline).result(timeout=10))
            pending = pool.submit(predict, port)
            deadline = time.monotonic() + 8
            while not port_file.exists() and time.monotonic() < deadline:
                time.sleep(0.025)
            provider_port = int(port_file.read_text())
            assert predict(port) == 409
            app.stdin.close()
            assert app.wait(timeout=6) == 0
            assert pending.result(timeout=2) == 502
            with socket.socket() as probe:
                assert probe.connect_ex(("127.0.0.1", provider_port)) != 0
        finally:
            if app.poll() is None:
                app.kill()

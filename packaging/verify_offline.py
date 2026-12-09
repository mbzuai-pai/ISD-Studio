"""Cold setup and offline use of an installed package, with real optional resources.

This downloads the separately licensed RiboLoop runtime, one checkpoint, one head and
one SAE with its Atlas evidence into ISD_STUDIO_DATA_DIR, so run it only where those
terms permit (see docs/development/licensing.md). Nothing is bundled or uploaded.

  verify_offline.py setup BINARY     fresh data directory; external setup while the
                                     unconfigured window stays open
  verify_offline.py control BINARY   inside the isolation: the provider's Python must
                                     be refused (macOS, Windows) or fail (Linux, where
                                     the capture records it) on the address it
                                     reached in setup
  verify_offline.py offline BINARY   inside the isolation: prediction, Atlas evidence
                                     and both exports from the installed window

The isolation wrappers in packaging/offline/ record every connection attempt. The
control run must produce one, which shows the recording works; the offline run must
produce none.
"""

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from installed_app import InstalledApp, isolated_env

HERE = Path(__file__).resolve().parent
PROBE = HERE / "offline/probe.py"
# The Linux namespace drops the packets, which its capture records; the macOS sandbox
# and Windows Firewall refuse the connection with a permission error.
NEGATIVE = "blocked" if sys.platform.startswith("linux") else "denied"
# Each setup command with its answers. Provider setup asks for consent to the licences,
# then whether to install the PyTorch build it chose (#75); the others ask once.
SETUP_STEPS = (
    (["--install-riboloop"], ["y", "y"]),
    (["--atlas-resources", "catalog"], ["y"]),
    (["--atlas-resources", "install", "RiboLoop-SAE-10M16X-Final"], ["y"]),
)
CONTROL_HOSTS = ("huggingface.co", "github.com")


def data_dir() -> Path:
    return Path(os.environ["ISD_STUDIO_DATA_DIR"]).resolve()


def provider_python(data: Path) -> Path:
    pattern = "*/Scripts/python.exe" if os.name == "nt" else "*/bin/python"
    found = list((data / "providers/riboloop").glob(pattern))
    if len(found) != 1:
        raise RuntimeError(f"Expected one provider interpreter, found {len(found)}")
    return found[0]


def probe(python: Path, mode: str, address: str) -> bool:
    """Whether packaging/offline/probe.py, run by python, saw the expected result."""
    run = subprocess.run([str(python), "-I", str(PROBE), mode, address], check=False)
    return run.returncode == 0


def app_env() -> dict[str, str]:
    return isolated_env({"ISD_STUDIO_DATA_DIR": str(data_dir())})


def setup(binary: Path) -> None:
    data = data_dir()
    if data.exists() and any(data.iterdir()):
        raise RuntimeError("Use an empty ISD_STUDIO_DATA_DIR for the cold setup")
    helper = binary.with_name("isd-runtime" + (".exe" if os.name == "nt" else ""))
    # The helper needs uv on PATH to create the provider environment, as for a user.
    helper_env = {**app_env(), "PATH": os.environ["PATH"]}
    with InstalledApp(binary, app_env()) as app:
        cold = app.check("check-cold", timeout=120)
        print(f"Unconfigured window: {json.dumps(cold)}", flush=True)
        started = time.monotonic()
        checks = 0
        for args, answers in SETUP_STEPS:
            # The person running this test has opted in to these resources.
            with subprocess.Popen(
                [str(helper), *args], env=helper_env, stdin=subprocess.PIPE, text=True
            ) as child:
                assert child.stdin is not None
                child.stdin.write("".join(f"{answer}\n" for answer in answers))
                child.stdin.close()
                while child.poll() is None:
                    if not app.alive():
                        child.terminate()
                        raise RuntimeError(
                            "The unconfigured window or its service exited during setup"
                        )
                    checks += 1
                    time.sleep(1)
            if child.returncode:
                raise RuntimeError(f"Setup {args} exited with {child.returncode}")
        took = time.monotonic() - started
        ready = app.check("check-installed", timeout=120)
        print(
            f"PASS: the unconfigured window (shell PID {app.process.pid}) and service "
            f"stayed up through {took:.0f}s of external setup ({checks} liveness "
            f"checks) and then reported: {json.dumps(ready)}",
            flush=True,
        )
        app.close()
    python = provider_python(data)
    for host in CONTROL_HOSTS:
        address = socket.gethostbyname(host)
        if probe(python, "connect", address):
            (data.parent / "network-control.json").write_text(
                json.dumps({"host": host, "address": address})
            )
            print(f"PASS: positive control reached {host} ({address}):443", flush=True)
            return
    raise RuntimeError(
        "The positive network control could not connect before isolation"
    )


def checkpoint(data: Path, result: dict[str, Any]) -> Path:
    provider = data / "providers/riboloop"
    model, revision = str(result["model"]), str(result["model_revision"])
    flat = provider / revision
    if (flat / "config.json").is_file():
        return flat
    return provider / "models" / model / revision


def control(binary: Path) -> None:
    data = data_dir()
    target = json.loads((data.parent / "network-control.json").read_text())
    if not probe(provider_python(data), NEGATIVE, target["address"]):
        raise RuntimeError(
            f"Network isolation failed: the provider's connection was not {NEGATIVE}"
        )
    print(
        f"PASS: negative control: the provider's Python was {NEGATIVE} on "
        f"{target['host']} ({target['address']}):443",
        flush=True,
    )


def offline(binary: Path) -> None:
    data = data_dir()
    python = provider_python(data)
    with InstalledApp(binary, app_env()) as app:
        report = app.check("check-offline", timeout=900)
        app.close()
    print(f"Offline run: {json.dumps(report)}", flush=True)

    prediction_file = Path(report["prediction_export"])
    prediction = json.loads(prediction_file.read_text(encoding="utf-8"))
    scores = prediction["scores"]
    if len(scores) != 13 or scores[0]["label"] != "tRNA":
        raise RuntimeError(f"Unexpected exported prediction: {scores[:2]}")
    subprocess.run(
        [
            str(python),
            "-I",
            str(HERE / "check_riboloop_reference.py"),
            str(prediction_file),
            str(data / "providers/riboloop"),
        ],
        check=True,
    )
    atlas_file = Path(report["atlas_export"])
    atlas = json.loads(atlas_file.read_text(encoding="utf-8"))
    if atlas["feature"] != 296 or not atlas["evidence_complete"]:
        raise RuntimeError("Unexpected exported Atlas result")
    subprocess.run(
        [
            str(python),
            "-I",
            str(HERE / "check_atlas.py"),
            str(atlas_file),
            str(data / "atlas/dictionaries" / atlas["sae_revision"]),
            str(checkpoint(data, atlas)),
        ],
        check=True,
    )
    print(
        f"PASS: offline prediction (top {scores[0]['label']} "
        f"{scores[0]['probability']:.9g}) and Atlas feature {atlas['feature']} "
        f"({len(atlas['evidence'])} published associations) were exported to "
        f"{prediction_file.name} and {atlas_file.name} and match the independent "
        "reference calculations",
        flush=True,
    )


if __name__ == "__main__":
    phase, binary_name = sys.argv[1:]
    binary = Path(binary_name).resolve(strict=True)
    {"setup": setup, "control": control, "offline": offline}[phase](binary)

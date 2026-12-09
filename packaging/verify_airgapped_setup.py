"""Provider setup without network access, from a wheelhouse (issue #69).

This downloads the separately licensed RiboLoop runtime and PyTorch into a folder and
copies one checkpoint and one head, so run it only where those terms permit (see
docs/development/licensing.md). Nothing is bundled or uploaded.

  verify_airgapped_setup.py prepare WHEELHOUSE SOURCE [--torch cpu|cuda]
      With network access. Studio's own --riboloop-wheelhouse downloads the provider
      packages for this computer into WHEELHOUSE, and the pinned 10M-Alpha checkpoint
      and ncRNA head are copied from SOURCE, the RiboLoop folder of a data directory
      where setup already ran (DATA/providers/riboloop), into WHEELHOUSE/resources.
  verify_airgapped_setup.py install WHEELHOUSE
      Inside the network isolation of packaging/offline/, with ISD_STUDIO_DATA_DIR set
      to a new folder: the resources are copied into place as a user would copy them,
      setup runs from the wheelhouse (answering yes), then one prediction runs and is
      compared with the independent upstream calculation in check_riboloop_reference.py.

On macOS (the wrapper's negative control first, with the same state file):

  ISD_SANDBOX_STATE=STATE bash packaging/offline/macos-sandbox.sh expect-attempt \\
    .venv/bin/python -I packaging/offline/probe.py denied
  ISD_SANDBOX_STATE=STATE ISD_STUDIO_DATA_DIR=NEW bash packaging/offline/macos-sandbox.sh \\
    expect-none .venv/bin/python packaging/verify_airgapped_setup.py install WHEELHOUSE

On Linux, with packaging/offline/linux-netns.sh in place of the macOS wrapper:

  sudo bash packaging/offline/linux-netns.sh expect-attempt control.pcap \\
    .venv/bin/python -I packaging/offline/probe.py blocked
  sudo ISD_STUDIO_DATA_DIR=NEW bash packaging/offline/linux-netns.sh expect-none \\
    run.pcap .venv/bin/python packaging/verify_airgapped_setup.py install WHEELHOUSE

On Linux without sudo, an unprivileged network namespace (unshare -rn) has no
interface but loopback, so no connection can leave it; packaging/verify_cuda_setup.sh
runs both commands that way, and records any IP connection attempt with strace where
strace is installed.

For a CUDA wheelhouse, install also embeds the example on the GPU and on the CPU and
requires them to agree within 2e-4, the gate's FP32 embedding tolerance.

uv and Python 3.11 must already be on the computer; setup does not download them.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from isd_studio.providers import models
from isd_studio.providers import riboloop as rl
from isd_studio.providers import torch_build as tb

HERE = Path(__file__).resolve().parent
EXAMPLE = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
RESOURCES = {rl.MODEL_REVISION: rl.MODEL_FILES, rl.HEAD_REVISION: rl.HEAD_FILES}


def runtime(*args: str, answers: str) -> None:
    subprocess.run(
        [sys.executable, "-m", "isd_studio.runtime", *args],
        input=answers,
        text=True,
        check=True,
    )


def prepare(wheelhouse: Path, source: Path, build: str) -> None:
    runtime("--riboloop-wheelhouse", str(wheelhouse), "--torch", build, answers="y\n")
    for revision, files in RESOURCES.items():
        for name in files:
            target = wheelhouse / "resources" / revision / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source / revision / name, target)
    print(f"Prepared {wheelhouse}: packages and the pinned checkpoint and head.")


def install(wheelhouse: Path) -> None:
    data = Path(os.environ["ISD_STUDIO_DATA_DIR"])
    root = data / "providers" / "riboloop"
    if root.exists():
        raise SystemExit(f"{root} exists; use a new ISD_STUDIO_DATA_DIR")
    for revision in RESOURCES:
        shutil.copytree(wheelhouse / "resources" / revision, root / revision)
    # Two answers: the licence question, then the build shown from the wheelhouse.
    runtime("--install-riboloop", "--wheelhouse", str(wheelhouse), answers="y\ny\n")
    record = tb.read_record(root / rl.RUNTIME_REVISION)
    if not rl.ready(root) or record.get("source") != "wheelhouse":
        raise SystemExit(f"Setup did not finish from the wheelhouse: {record}")
    result = rl.predict(
        {
            "inputs": {"sequence": EXAMPLE},
            "data_source": "air-gapped check",
            "parameters": {},
        }
    )
    export = {
        "sequence": result["outputs"]["sequence"],
        "model": result["model_id"],
        "model_revision": result["model_revision"],
        **result["parameters"],
        "scores": result["outputs"]["scores"],
    }
    top = json.loads(json.dumps(export["scores"]))[0]["label"]
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "prediction.json"
        path.write_text(json.dumps(export), encoding="utf-8")
        subprocess.run(
            [
                str(rl.python_path(root)),
                "-I",
                str(HERE / "check_riboloop_reference.py"),
                str(path),
                str(root),
            ],
            check=True,
        )
    gpu = ""
    if record["build"] == "cuda":
        # The prediction above runs on the CPU; the CUDA build must also compute on
        # the GPU without network access, as Studio's GPU jobs do.
        one = [{"id": "trna", "sequence": EXAMPLE}]
        on_gpu = models.embed_batch("10M-Alpha", one, device="cuda", level="sequence")
        on_cpu = models.embed_batch("10M-Alpha", one, device="cpu", level="sequence")
        difference = max(
            abs(a - b)
            for a, b in zip(
                on_gpu["records"][0]["sequence_embedding"],
                on_cpu["records"][0]["sequence_embedding"],
                strict=True,
            )
        )
        if on_gpu["device_name"] in (None, "CPU") or difference > 2e-4:
            raise SystemExit(
                f"GPU embedding failed: device {on_gpu['device_name']}, "
                f"{difference:.3g} from the CPU (limit 2e-4)"
            )
        gpu = (
            f" On the {on_gpu['device_name']}, the example's embedding is within "
            f"{difference:.2g} of the CPU's (limit 2e-4)."
        )
    print(
        f"PASS: PyTorch {record['torch']} ({record['build']} build) was installed from "
        f"the wheelhouse without network access, and a prediction (top "
        f"{top}) matches the upstream calculation.{gpu}",
        flush=True,
    )


if __name__ == "__main__":
    phase, *rest = sys.argv[1:]
    if phase == "prepare":
        build = rest[3] if rest[2:3] == ["--torch"] else "cpu"
        prepare(Path(rest[0]).resolve(), Path(rest[1]).resolve(), build)
    elif phase == "install":
        install(Path(rest[0]).resolve())
    else:
        raise SystemExit(__doc__)

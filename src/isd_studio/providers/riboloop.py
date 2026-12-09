"""The separately installed RiboLoop provider: setup, status and one prediction workflow."""

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import threading
from collections.abc import Callable, Sequence
from dataclasses import asdict, replace
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from isd_studio.core.provider import JsonValue, Provider, RunRequest, RunResult
from isd_studio.external import external_dll_search, external_env
from isd_studio.providers import torch_build as tb

MODEL = "mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base"
MODEL_REVISION = "f45fbee7d60a139f7f0a608054e63feb89fb1727"
HEADS = "mbzuai-pai-lab/RiboLoop-Heads"
HEAD_REVISION = "f3be8025793b921be24a522f036cdd4b0e88faf9"
RUNTIME_REVISION = "bd1ad93d4de5a097b64aa46cebdc2d6a2283153c"
HEAD = "10M-Alpha/function/ncrna_class/seed-44"
MODEL_FILES = (
    "model.safetensors",
    "config.json",
    "vocab.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "README.md",
    "LICENSE",
    "NOTICE",
    "THIRD_PARTY_LICENSES.md",
)
HEAD_FILES = (
    f"{HEAD}/model.safetensors",
    f"{HEAD}/config.json",
    "10M-Alpha/function/ncrna_class/config.json",
    "README.md",
    "LICENSE",
)
WORKER = Path(__file__).with_name("riboloop_worker.py")
_worker_lock = threading.Lock()
_active: subprocess.Popen[str] | None = None
_closing = False


def data_root() -> Path:
    override = os.environ.get("ISD_STUDIO_DATA_DIR")
    if override:
        data = Path(override)
    elif sys.platform == "darwin":
        data = Path.home() / "Library/Application Support/ISD Studio"
    elif sys.platform == "win32":
        data = Path(os.environ["LOCALAPPDATA"]) / "ISD Studio"
    else:
        data = (
            Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
            / "isd-studio"
        )
    return data / "providers/riboloop"


def python_path(root: Path) -> Path:
    return (
        root
        / RUNTIME_REVISION
        / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    )


def runtime_ready(root: Path) -> bool:
    venv = root / RUNTIME_REVISION
    site = venv / (
        "Lib/site-packages" if os.name == "nt" else "lib/python3.11/site-packages"
    )
    return python_path(root).is_file() and all(
        (site / module / "__init__.py").is_file()
        for module in ("riboloop", "torch", "transformers", "safetensors")
    )


def ready(root: Path) -> bool:
    return (
        runtime_ready(root)
        and all((root / MODEL_REVISION / item).is_file() for item in MODEL_FILES)
        and all((root / HEAD_REVISION / item).is_file() for item in HEAD_FILES)
    )


def setup_command(*arguments: str) -> str:
    args = [sys.executable]
    if not getattr(sys, "frozen", False):
        args.extend(["-m", "isd_studio.runtime"])
    args.extend(arguments or ("--install-riboloop",))
    if os.name == "nt":
        return "& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in args)
    return shlex.join(args)


def stop_predictions() -> None:
    global _closing
    with _worker_lock:
        _closing = True
        if _active is not None and _active.poll() is None:
            _active.kill()
            _active.wait(timeout=3)


def uv_program() -> str:
    uv = shutil.which("uv")
    if uv is None:
        raise SystemExit(
            "Install uv from https://docs.astral.sh/uv/ and run this command again."
        )
    return uv


def wheelhouse_manifest(wheelhouse: Path) -> dict[str, Any]:
    """The manifest ``--riboloop-wheelhouse`` wrote, checked against this Studio and machine."""
    try:
        manifest: dict[str, Any] = json.loads(
            (wheelhouse / tb.WHEELHOUSE_MANIFEST).read_text("utf-8")
        )
    except (OSError, ValueError) as exc:
        raise SystemExit(
            f"{wheelhouse} is not a RiboLoop wheelhouse ({exc}). Prepare one with: "
            + setup_command("--riboloop-wheelhouse", "DIRECTORY")
        ) from exc
    here = tb.system()
    if manifest.get("riboloop_revision") != RUNTIME_REVISION:
        raise SystemExit(
            f"The wheelhouse holds RiboLoop {manifest.get('riboloop_revision')}, but "
            f"this Studio needs {RUNTIME_REVISION}. Prepare it again with this Studio."
        )
    if (manifest.get("system"), manifest.get("machine")) != here:
        raise SystemExit(
            f"The wheelhouse was prepared for {manifest.get('system')} on "
            f"{manifest.get('machine')}, not for {here[0]} on {here[1]}."
        )
    import hashlib

    for entry in manifest.get("files", []):
        path = wheelhouse / entry["name"]
        digest = hashlib.sha256()
        try:
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(1 << 20), b""):
                    digest.update(block)
        except OSError as exc:
            raise SystemExit(f"The wheelhouse is incomplete: {exc}") from exc
        if digest.hexdigest() != entry["sha256"]:
            raise SystemExit(
                f"{entry['name']} in the wheelhouse differs from the file that was "
                "downloaded; copy the wheelhouse again."
            )
    return manifest


def verify_runtime(root: Path, build: tb.Build) -> dict[str, Any]:
    """Run the installed PyTorch once; for the CUDA build, on the GPU."""
    script = (
        "import json, torch\n"
        "r = {'torch': torch.__version__, 'cuda': torch.version.cuda,"
        " 'cuda_available': torch.cuda.is_available()}\n"
        "if r['cuda_available']:\n"
        "    x = torch.ones((2, 2), device='cuda')\n"
        "    r['check'] = float((x @ x).sum().cpu())\n"
        "    r['device'] = torch.cuda.get_device_name(0)\n"
        "    r['compute_capability'] = '%d.%d' % torch.cuda.get_device_capability(0)\n"
        "print(json.dumps(r))\n"
    )
    with external_dll_search():
        done = subprocess.run(
            [str(python_path(root)), "-I", "-c", script],
            capture_output=True,
            text=True,
            env=external_env(),
            timeout=300,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    if done.returncode:
        lines = done.stderr.strip().splitlines()
        raise RuntimeError(lines[-1] if lines else f"exit {done.returncode}")
    result: dict[str, Any] = json.loads(done.stdout)
    if build == "cuda" and not (
        result["cuda_available"] and result.get("check") == 8.0
    ):
        raise RuntimeError(
            "PyTorch "
            + str(result["torch"])
            + " is installed, but it cannot compute on the GPU"
            + (
                ""
                if result["cuda_available"]
                else " (torch.cuda.is_available() is False)"
            )
        )
    return result


def create_runtime(
    uv: str, root: Path, choice: tb.Choice, wheelhouse: Path | None
) -> dict[str, Any]:
    """Create the provider environment with this build, check it and record it."""
    venv = root / RUNTIME_REVISION
    env = external_env()
    offline = ["--offline"] if wheelhouse else []
    with external_dll_search():
        subprocess.run(
            [uv, "venv", "--python", tb.PYTHON, *offline, str(venv)],
            check=True,
            env=env,
        )
        subprocess.run(
            install_arguments(uv, python_path(root), choice.build, wheelhouse),
            check=True,
            env=env,
        )
    result = verify_runtime(root, choice.build)
    record = {
        "build": choice.build,
        "torch": result["torch"],
        "cuda": result["cuda"],
        "reason": choice.reason,
        "gpu": tb.gpu_json(choice.gpu),
        "verified": result,
        "source": "wheelhouse" if wheelhouse else "package indexes",
    }
    tb.write_record(venv, record)
    return record


def install_arguments(
    uv: str, python: Path, build: tb.Build, wheelhouse: Path | None
) -> list[str]:
    """The ``uv pip install`` command for a build, from the indexes or a wheelhouse."""
    source = (
        ["--offline", "--no-index", "--find-links", str(wheelhouse)]
        if wheelhouse
        else ["--torch-backend", tb.backend(build)]
    )
    return [
        uv,
        "pip",
        "install",
        "--python",
        str(python),
        *source,
        *tb.requirements(RUNTIME_REVISION, wheelhouse=wheelhouse is not None),
    ]


def ensure_runtime(
    root: Path,
    requested: Literal["auto", "cpu", "cuda"] = "auto",
    wheelhouse: Path | None = None,
    ask: Callable[[str], str] = input,
) -> None:
    """Create or update the provider environment with the PyTorch build for this machine.

    A new environment, or a switch to another build that ``requested`` names, shows the
    build, the reason and the download size and asks first. An installed environment
    keeps its build unless ``requested`` names the other one: setup never switches on
    its own.
    """
    uv = uv_program()
    os_name, machine = tb.system()
    if wheelhouse is not None:
        built = wheelhouse_manifest(wheelhouse)["build"]
        if requested not in ("auto", built):
            raise SystemExit(
                f"The wheelhouse holds the {built} build, not the {requested} build."
            )
        requested = built
    report = None if os_name == "Darwin" else tb.nvidia_smi()
    try:
        choice = tb.choose(os_name, machine, report, requested)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    root.mkdir(parents=True, exist_ok=True)
    venv = root / RUNTIME_REVISION
    previous = venv.with_name(venv.name + ".previous")
    if previous.exists():
        # A switch was interrupted. The new environment counts only once its record,
        # written after its check, exists; otherwise the old one is put back.
        if (venv / tb.RECORD).is_file():
            shutil.rmtree(previous)
        else:
            shutil.rmtree(venv, ignore_errors=True)
            previous.rename(venv)
    current = tb.installed_version(venv) if python_path(root).is_file() else None
    if current is not None and (
        requested == "auto" or tb.build_of(current) == choice.build
    ):
        keep = tb.build_of(current)
        print(f"PyTorch {current} is installed; setup keeps it.")
        if requested == "auto" and keep == "cpu" and choice.build == "cuda":
            print(
                f"The {choice.gpu.name if choice.gpu else 'NVIDIA GPU'} could use the "
                "CUDA build. To switch, run: "
                + setup_command("--install-riboloop", "--torch", "cuda")
            )
        with external_dll_search():
            subprocess.run(
                install_arguments(uv, python_path(root), keep, wheelhouse),
                check=True,
                env=external_env(),
            )
        return
    if wheelhouse is not None:
        reason = f"The wheelhouse holds the {choice.build.upper()} build."
        choice = replace(choice, reason=reason)
    print(tb.consent_text(os_name, machine, choice, wheelhouse))
    if current is not None:
        print(
            f"Installed now: PyTorch {current}. Setup builds the new environment "
            "first and removes the old one only once the new one works."
        )
    other = choice.build == "cuda" and wheelhouse is None
    prompt = (
        "Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel] "
        if other
        else f"Install {tb.label(os_name, choice.build)}? [y/N] "
    )
    answer = ask(prompt).strip().lower()
    if other and answer in {"c", "cpu"}:
        choice = tb.choose(os_name, machine, report, "cpu")
        print(f"Installing the CPU build ({tb.size_text(os_name, machine, 'cpu')}).")
    elif answer not in {"y", "yes"}:
        raise SystemExit("Setup cancelled; nothing was downloaded or changed.")
    if venv.exists():
        venv.rename(previous)
    try:
        create_runtime(uv, root, choice, wheelhouse)
    except BaseException as exc:
        shutil.rmtree(venv, ignore_errors=True)
        if previous.exists():
            previous.rename(venv)
        kept = (
            f"PyTorch {current} stays installed."
            if current
            else "Nothing was installed."
        )
        if isinstance(exc, (RuntimeError, subprocess.CalledProcessError)):
            cpu = setup_command("--install-riboloop", "--torch", "cpu")
            raise SystemExit(
                f"Setup of the {choice.build.upper()} build failed: {exc}. {kept}"
                + (
                    f" To install the CPU build instead, run: {cpu}"
                    if choice.build == "cuda"
                    else ""
                )
            ) from exc
        raise
    shutil.rmtree(previous, ignore_errors=True)
    print(f"Installed {tb.label(os_name, choice.build)}.")


def download_files(
    root: Path, repo: str, revision: str, destination: Path, files: list[str]
) -> None:
    with external_dll_search():
        subprocess.run(
            [
                str(python_path(root)),
                "-I",
                str(WORKER),
                "download",
                repo,
                revision,
                str(destination),
                *files,
            ],
            env=external_env(),
            check=True,
        )


def install(argv: Sequence[str] = ()) -> None:
    parser = argparse.ArgumentParser(
        prog="--install-riboloop",
        description="Set up the optional RiboLoop provider, a checkpoint and a head.",
    )
    parser.add_argument(
        "--torch",
        choices=("auto", "cpu", "cuda"),
        default="auto",
        help="PyTorch build. auto: CUDA for an NVIDIA GPU and driver that Studio's "
        "CUDA build supports, CPU otherwise (macOS: the standard build).",
    )
    parser.add_argument(
        "--wheelhouse",
        type=Path,
        help="install without network access from a folder prepared with "
        "--riboloop-wheelhouse",
    )
    args = parser.parse_args(list(argv))
    print(
        "Optional RiboLoop provider for noncommercial use.\n"
        "Code: PolyForm Noncommercial 1.0.0 — https://github.com/mbzuai-pai/RiboLoop/blob/"
        f"{RUNTIME_REVISION}/LICENSE\n"
        f"Model and head: CC BY-NC 4.0 — https://huggingface.co/{MODEL} "
        f"and https://huggingface.co/{HEADS}\n"
        "Installation downloads the upstream runtime, PyTorch (setup shows which build "
        "and its size before fetching it), one checkpoint and one head."
    )
    if input(
        "Download these separately licensed resources? [y/N] "
    ).strip().lower() not in {"y", "yes"}:
        return
    root = data_root()
    ensure_runtime(root, args.torch, args.wheelhouse)
    for repo, revision, files in (
        (MODEL, MODEL_REVISION, MODEL_FILES),
        (HEADS, HEAD_REVISION, HEAD_FILES),
    ):
        if all((root / revision / item).is_file() for item in files):
            continue  # already here, for example copied for an offline installation
        if args.wheelhouse is not None:
            raise SystemExit(
                f"{repo} at {revision[:8]} is not in {root / revision}. Without "
                "network access, copy that folder from a computer where setup ran."
            )
        download_files(root, repo, revision, root / revision, list(files))
    if not ready(root):
        raise RuntimeError(
            "RiboLoop setup did not produce the required files. Run setup again."
        )
    print(f"RiboLoop is ready for offline prediction. Resources: {root}")


TARGET_NAMES = {
    "macos-arm64": ("Darwin", "arm64"),
    "linux-x86_64": ("Linux", "x86_64"),
    "linux-aarch64": ("Linux", "aarch64"),
    "windows-amd64": ("Windows", "AMD64"),
}


def prepare_wheelhouse(argv: Sequence[str] = ()) -> None:
    """Download the provider packages for one build, to install where there is no network."""
    import hashlib
    import http.client
    import time
    import tomllib
    import urllib.error
    import urllib.parse
    import urllib.request

    parser = argparse.ArgumentParser(
        prog="--riboloop-wheelhouse",
        description="Download the RiboLoop provider's packages for one PyTorch build "
        "into a folder, for --install-riboloop --wheelhouse on a computer without "
        "network access.",
    )
    parser.add_argument("directory", type=Path)
    parser.add_argument("--torch", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument(
        "--target",
        choices=sorted(TARGET_NAMES),
        help="the computer that will install from the folder (default: this one)",
    )
    args = parser.parse_args(list(argv))
    os_name, machine = TARGET_NAMES[args.target] if args.target else tb.system()
    if args.torch != "auto":
        where = "this computer" if args.target is None else args.target
        choice = tb.Choice(
            args.torch,
            f"You chose the {args.torch.upper()} build for {where}.",
            None,
            None,
        )
    elif args.target is None:
        report = None if os_name == "Darwin" else tb.nvidia_smi()
        choice = tb.choose(os_name, machine, report)
    else:
        raise SystemExit("For another computer, name the build: --torch cpu or cuda.")
    build = choice.build
    if (os_name, machine, build) not in tb.TARGETS:
        raise SystemExit(f"Studio has no {build} build for {os_name} on {machine}.")
    print(tb.consent_text(os_name, machine, choice))
    if input("Download these packages? [y/N] ").strip().lower() not in {"y", "yes"}:
        return
    uv = uv_program()
    folder: Path = args.directory
    folder.mkdir(parents=True, exist_ok=True)
    requirements = folder / "requirements.in"
    requirements.write_text("\n".join(tb.requirements(RUNTIME_REVISION)) + "\n")
    lock = folder / "pylock.toml"
    subprocess.run(
        [
            uv,
            "pip",
            "compile",
            str(requirements),
            "--python-version",
            tb.PYTHON,
            "--python-platform",
            tb.UV_PLATFORMS[(os_name, machine)],
            "--torch-backend",
            tb.backend(build),
            "--format",
            "pylock.toml",
            "-o",
            str(lock),
            "-q",
        ],
        check=True,
        env=external_env(),
    )
    files: list[dict[str, str]] = []

    def sha256_of(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1 << 20), b""):
                digest.update(block)
        return digest.hexdigest()

    def download(url: str, target: Path, resume: bool) -> None:
        """Fetch url into target, resuming a partial copy where the server allows."""
        for attempt in range(6):
            have = target.stat().st_size if resume and target.is_file() else 0
            headers = {"Range": f"bytes={have}-"} if have else {}
            try:
                request = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(request, timeout=60) as response:
                    mode = "ab" if have and response.status == 206 else "wb"
                    # Only a file of known length is resumed: GitHub generates
                    # source archives on request, and a range of a new one need not
                    # continue the old.
                    resume = response.headers.get("Content-Length") is not None
                    with target.open(mode) as out:
                        while block := response.read(1 << 20):
                            out.write(block)
                return
            except urllib.error.HTTPError as exc:
                if exc.code == 416 and have:  # nothing left to fetch
                    return
                if attempt == 5:
                    raise SystemExit(
                        f"Could not download {target.name}: {exc}"
                    ) from exc
            except (OSError, http.client.HTTPException) as exc:
                if attempt == 5:
                    raise SystemExit(
                        f"Could not download {target.name}: {exc}. Run the same "
                        "command again; it keeps what it has and resumes."
                    ) from exc
            time.sleep(2**attempt)

    def fetch(url: str, sha256: str | None, name: str) -> Path:
        """A verified copy of url: kept from an earlier run, resumed, or fetched anew."""
        target = folder / name
        if sha256 is not None and target.is_file() and sha256_of(target) == sha256:
            return target  # complete from an earlier, interrupted run of this command
        download(url, target, resume=True)
        if sha256 is not None and sha256_of(target) != sha256:
            download(url, target, resume=False)  # a resumed copy can be inconsistent
            if sha256_of(target) != sha256:
                target.unlink()
                raise SystemExit(f"{name} does not match the hash its index records.")
        return target

    for package in tomllib.loads(lock.read_text(encoding="utf-8"))["packages"]:
        if "archive" in package:  # the RiboLoop runtime at its pinned revision
            archive = package["archive"]
            source = fetch(
                archive["url"],
                archive.get("hashes", {}).get("sha256"),
                f"riboloop-{RUNTIME_REVISION}.tar.gz",
            )
            subprocess.run(
                [uv, "build", "--wheel", "--out-dir", str(folder), str(source)],
                check=True,
                env=external_env(),
            )
            source.unlink()
            continue
        for wheel in package.get("wheels", []):
            name = wheel.get("name") or urllib.parse.unquote(
                wheel["url"].split("#")[0].rsplit("/", 1)[-1]
            )
            fetch(wheel["url"], wheel.get("hashes", {}).get("sha256"), name)
            print(f"  {name}", flush=True)
    total = 0
    for path in sorted(folder.glob("*.whl")):
        files.append({"name": path.name, "sha256": sha256_of(path)})
        total += path.stat().st_size
    manifest = {
        "riboloop_revision": RUNTIME_REVISION,
        "system": os_name,
        "machine": machine,
        "build": build,
        "python": tb.PYTHON,
        "torch": tb.TORCH,
        "files": files,
    }
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(
        json.dumps(manifest, indent=1) + "\n", encoding="utf-8"
    )
    print(
        f"Wheelhouse ready: {len(files)} packages, {total / 1e9:.2f} GB, in {folder}. "
        "Copy this folder to the other computer and run setup there with "
        "--wheelhouse FOLDER."
    )


@lru_cache(maxsize=2)
def _probe_devices(python: Path, exists: bool) -> tuple[tuple[str, str], ...]:
    devices = [("cpu", "CPU")]
    if not exists:
        return tuple(devices)
    script = (
        "import json, torch\n"
        "devices = []\n"
        "if torch.cuda.is_available(): devices.append(('cuda', torch.cuda.get_device_name(0)))\n"
        "if torch.backends.mps.is_available(): devices.append(('mps', 'Apple Metal (MPS)'))\n"
        "print(json.dumps(devices))"
    )
    with external_dll_search():
        process = subprocess.Popen(
            [str(python), "-I", "-c", script],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=external_env(),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    try:
        output, stderr = process.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        raise
    if process.returncode:
        raise RuntimeError(stderr.strip())
    devices.extend((key, name) for key, name in json.loads(output))
    return tuple(devices)


def device_options() -> dict[str, str]:
    """The devices the installed PyTorch can use, with their names."""
    python = python_path(data_root())
    try:
        return dict(_probe_devices(python, python.is_file()))
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
        # Retry discovery on the next request if a provider is still being installed.
        return {"cpu": "CPU"}


def torch_status(root: Path) -> dict[str, Any]:
    """Which PyTorch build is installed, why, and whether an NVIDIA GPU sits unused."""
    os_name, machine = tb.system()
    venv = root / RUNTIME_REVISION
    version = tb.installed_version(venv) if python_path(root).is_file() else None
    build = tb.build_of(version) if version else None
    report = None if os_name == "Darwin" else tb.nvidia_report()
    choice = tb.choose(os_name, machine, report)
    listed = choice.gpu or (report.gpus[0] if report and report.gpus else None)
    switch_to: tb.Build | None = None
    if build == "cpu" and choice.gpu is not None:
        switch_to = "cuda"
    elif build == "cuda":
        switch_to = "cpu"
    return {
        "installed": version is not None,
        "build": build,
        "version": version,
        "label": tb.label(os_name, build) if build else None,
        "reason": (
            tb.read_record(venv).get("reason")
            or (tb.EARLIER_MACOS if os_name == "Darwin" else tb.EARLIER)
        )
        if version
        else None,
        "recommended_build": choice.build,
        "recommended_reason": choice.reason,
        "nvidia_gpu": None
        if listed is None
        else {
            **asdict(listed),
            "usable": choice.gpu is not None,
            "problem": choice.problem,
        },
        "gpu_unused": switch_to == "cuda",
        "switch_to": switch_to,
        "switch_command": setup_command("--install-riboloop", "--torch", switch_to)
        if switch_to
        else None,
        "switch_download": tb.size_text(os_name, machine, switch_to)
        if switch_to
        else None,
        "cpu_setup_command": setup_command("--install-riboloop", "--torch", "cpu")
        if version is None and choice.build == "cuda"
        else None,
        "note": tb.NO_NVIDIA if choice.problem == tb.NO_NVIDIA else None,
    }


def normalize_sequence(raw: JsonValue) -> str:
    if not isinstance(raw, str):
        raise TypeError("Enter a single RNA sequence.")
    sequence = "".join(raw.split()).upper()
    if not 1 <= len(sequence) <= 1022:
        raise ValueError("Enter a sequence between 1 and 1,022 nucleotides.")
    if set(sequence) - set("ACGU"):
        raise ValueError("Enter one RNA sequence using A, C, G and U.")
    return sequence


def predict(request: RunRequest) -> RunResult:
    sequence = normalize_sequence(request["inputs"].get("sequence"))
    root = data_root()
    if not ready(root):
        raise FileNotFoundError(
            "Set up the optional RiboLoop provider before running a prediction."
        )
    env = external_env()
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    global _active
    with _worker_lock:
        if _closing or _active is not None:
            raise BlockingIOError("The provider is busy or shutting down.")
        with external_dll_search():
            process = subprocess.Popen(
                [
                    str(python_path(root)),
                    "-I",
                    str(WORKER),
                    "predict",
                    str(root / MODEL_REVISION),
                    str(root / HEAD_REVISION),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        _active = process
    try:
        try:
            stdout, stderr = process.communicate(sequence, timeout=180)
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
            raise
        if process.returncode:
            raise subprocess.CalledProcessError(
                process.returncode, process.args, stderr=stderr
            )
        try:
            scores = json.loads(stdout)
        except json.JSONDecodeError as exc:
            raise subprocess.SubprocessError(
                "The provider returned invalid scores."
            ) from exc
    finally:
        with _worker_lock:
            _active = None
    return {
        "outputs": {"sequence": sequence, "scores": scores},
        "model_id": MODEL,
        "model_revision": MODEL_REVISION,
        "data_source": request["data_source"],
        "parameters": {
            "head": HEAD,
            "head_repository": HEADS,
            "head_revision": HEAD_REVISION,
            "runtime_revision": RUNTIME_REVISION,
            "depth": 12,
            "seed": 44,
            "device": "cpu",
        },
    }


provider: Provider = {"predict": predict}

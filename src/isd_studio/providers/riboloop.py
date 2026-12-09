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
    """uv, at least version MIN_UV; setup's only installer."""
    uv = shutil.which("uv")
    if uv is None:
        raise SystemExit(
            "Install uv from https://docs.astral.sh/uv/ and run this command again."
        )
    tb.check_uv(uv)
    return uv


def uv_env() -> dict[str, str]:
    """The environment for uv: external_env() without uv settings that could change it."""
    return tb.uv_environment(external_env())


def wheelhouse_lock(wheelhouse: Path) -> tuple[dict[str, Any], dict[str, Path]]:
    """A wheelhouse's manifest and files, all checked; SystemExit if anything differs."""
    try:
        manifest: dict[str, Any] = json.loads(
            (wheelhouse / tb.WHEELHOUSE_MANIFEST).read_text("utf-8")
        )
    except (OSError, ValueError) as exc:
        raise SystemExit(
            f"{wheelhouse} is not a RiboLoop wheelhouse ({exc}). Prepare one with: "
            + setup_command("--riboloop-wheelhouse", "FOLDER")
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
    build = manifest.get("build")
    if build not in ("cpu", "cuda"):
        raise SystemExit(f"The wheelhouse names no known build ({build!r}).")
    lock = wheelhouse / tb.WHEELHOUSE_LOCK
    committed = tb.lock_path(here[0], here[1], build)
    try:
        lock_hash = tb.file_sha256(lock)
    except OSError as exc:
        raise SystemExit(f"The wheelhouse has no lock: {exc}") from exc
    if lock_hash != manifest.get("lock_sha256"):
        raise SystemExit(
            "The wheelhouse's lock differs from the one its manifest records."
        )
    if lock_hash != tb.file_sha256(committed):
        raise SystemExit(
            "The wheelhouse was prepared by another version of Studio, whose lock "
            "differs from this one's. Prepare it again with this Studio."
        )
    files = {}
    for entry in tb.read_lock(lock, build):
        path = wheelhouse / entry.filename
        try:
            matches = tb.file_sha256(path) == entry.sha256
        except OSError as exc:
            raise SystemExit(f"The wheelhouse is incomplete: {exc}") from exc
        if not matches:
            raise SystemExit(
                f"{entry.filename} in the wheelhouse differs from the file its lock "
                "records; copy the wheelhouse again."
            )
        files[entry.filename] = path
    return manifest, files


def verify_runtime(root: Path, build: tb.Build, gpu: tb.Gpu | None) -> dict[str, Any]:
    """Run the installed PyTorch once; for the CUDA build, on the selected GPU.

    The check computes a small product with an activation on the CPU and, for the CUDA
    build, on the GPU that passed selection (CUDA devices numbered in PCI bus order, as
    nvidia-smi numbers them), and requires them to agree.
    """
    script = (
        "import json, sys, torch\n"
        "r = {'torch': torch.__version__, 'cuda': torch.version.cuda,"
        " 'cuda_available': torch.cuda.is_available()}\n"
        "x = torch.arange(16, dtype=torch.float32).reshape(4, 4) / 16\n"
        "expected = float((torch.sigmoid(x @ x) * x).sum())\n"
        "if r['cuda_available'] and sys.argv[1] == 'cuda':\n"
        "    d = torch.device('cuda', int(sys.argv[2]))\n"
        "    y = x.to(d)\n"
        "    r['difference'] = abs(float((torch.sigmoid(y @ y) * y).sum().cpu()) - expected)\n"
        "    r['device'] = torch.cuda.get_device_name(d)\n"
        "    r['device_index'] = d.index\n"
        "    r['compute_capability'] = '%d.%d' % torch.cuda.get_device_capability(d)\n"
        "print(json.dumps(r))\n"
    )
    index = gpu.index if gpu is not None and gpu.index is not None else 0
    env = {**external_env(), "CUDA_DEVICE_ORDER": "PCI_BUS_ID"}
    try:
        with external_dll_search():
            done = subprocess.run(
                [str(python_path(root)), "-I", "-c", script, build, str(index)],
                capture_output=True,
                text=True,
                env=env,
                timeout=300,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            "the installed PyTorch did not finish its check within 300 s"
        ) from exc
    if done.returncode:
        lines = done.stderr.strip().splitlines()
        raise RuntimeError(lines[-1] if lines else f"exit {done.returncode}")
    result: dict[str, Any] = json.loads(done.stdout)
    if build == "cuda" and not (
        result["cuda_available"] and result.get("difference", 1.0) < 1e-4
    ):
        raise RuntimeError(
            f"PyTorch {result['torch']} is installed, but it cannot compute on the GPU"
            + (
                ""
                if result["cuda_available"]
                else " (torch.cuda.is_available() is False)"
            )
        )
    return result


def install_commands(
    uv: str,
    python: Path,
    entries: list[tb.LockEntry],
    files: dict[str, Path] | None,
    folder: Path,
) -> list[list[str]]:
    """uv commands that install exactly the locked files, verified by their hashes.

    Wheels first; then the RiboLoop source, built by the locked hatchling already in the
    environment (no isolated build environment, so nothing else is fetched); then a
    dependency check. ``files`` maps file names to a wheelhouse's copies.
    """

    def requirements(name: str, subset: list[tb.LockEntry]) -> Path:
        path = folder / name
        path.write_text(
            "".join(
                f"{e.name} @ {files[e.filename].resolve().as_uri() if files else e.url}"
                f" --hash=sha256:{e.sha256}\n"
                for e in subset
            ),
            encoding="utf-8",
        )
        return path

    wheels = requirements("wheels.txt", [e for e in entries if not e.is_source])
    source = requirements("source.txt", [e for e in entries if e.is_source])
    common = [uv, "pip", "install", "--no-config", "--python", str(python)]
    strict = ["--no-index", "--no-deps", "--require-hashes"]
    offline = ["--offline"] if files else []
    return [
        [*common, *strict, *offline, "-r", str(wheels)],
        [*common, *strict, *offline, "--no-build-isolation", "-r", str(source)],
        [uv, "pip", "check", "--no-config", "--python", str(python)],
    ]


def create_runtime(
    uv: str,
    root: Path,
    choice: tb.Choice,
    wheelhouse: Path | None,
    files: dict[str, Path] | None,
) -> dict[str, Any]:
    """Create the provider environment from the locked files, check it and record it."""
    import tempfile

    os_name, machine = tb.system()
    lock = tb.lock_path(os_name, machine, choice.build)
    entries = tb.read_lock(lock, choice.build)
    venv = root / RUNTIME_REVISION
    env = uv_env()
    offline = ["--offline"] if wheelhouse else []
    with tempfile.TemporaryDirectory() as work, external_dll_search():
        subprocess.run(
            [uv, "venv", "--no-config", "--python", tb.PYTHON, *offline, str(venv)],
            check=True,
            env=env,
        )
        for command in install_commands(
            uv, python_path(root), entries, files, Path(work)
        ):
            subprocess.run(command, check=True, env=env)
    result = verify_runtime(root, choice.build, choice.gpu)
    record = {
        "build": choice.build,
        "torch": result["torch"],
        "cuda": result["cuda"],
        "reason": choice.reason,
        "warning": choice.warning,
        "gpu": tb.gpu_json(choice.gpu),
        "verified": result,
        "lock": lock.name,
        "lock_sha256": tb.file_sha256(lock),
        "source": "wheelhouse" if wheelhouse else "package indexes",
    }
    tb.write_record(venv, record)
    return record


def wheelhouse_build(wheelhouse: Path) -> str:
    """The build a wheelhouse's manifest names (its files are checked before installing)."""
    try:
        manifest = json.loads((wheelhouse / tb.WHEELHOUSE_MANIFEST).read_text("utf-8"))
        build = manifest["build"]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(
            f"{wheelhouse} is not a RiboLoop wheelhouse ({exc}). Prepare one with: "
            + setup_command("--riboloop-wheelhouse", "FOLDER")
        ) from exc
    if build not in ("cpu", "cuda"):
        raise SystemExit(f"The wheelhouse names no known build ({build!r}).")
    return str(build)


def runtime_kept(root: Path, requested: str) -> bool:
    """Whether setup keeps the installed environment as it is and installs nothing."""
    venv = root / RUNTIME_REVISION
    if venv.with_name(venv.name + ".previous").exists() or not runtime_ready(root):
        return False
    current = tb.installed_version(venv)
    return current is not None and requested in ("auto", tb.build_of(current))


def ensure_runtime(
    root: Path,
    requested: Literal["auto", "cpu", "cuda"] = "auto",
    wheelhouse: Path | None = None,
    ask: Callable[[str], str] = input,
) -> None:
    """Create the provider environment with the PyTorch build for this machine.

    A new environment, or a switch to another build that ``requested`` names, shows the
    build, the reason, the size and, for the CUDA build, NVIDIA's terms, and asks first.
    A working environment keeps its build unless ``requested`` names the other one:
    setup never switches on its own and then installs nothing.
    """
    os_name, machine = tb.system()
    if wheelhouse is not None:
        built = wheelhouse_build(wheelhouse)
        if requested not in ("auto", built):
            raise SystemExit(
                f"The wheelhouse holds the {built} build, not the {requested} build."
            )
        requested = built  # type: ignore[assignment]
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
    report = None if os_name == "Darwin" else tb.nvidia_smi()
    if runtime_kept(root, requested):
        current = tb.installed_version(venv)
        print(f"PyTorch {current} is installed; setup keeps it and installs nothing.")
        if requested == "auto" and current and tb.build_of(current) == "cpu":
            usable = tb.choose(os_name, machine, report)
            if usable.build == "cuda":
                print(
                    f"The {usable.gpu.name if usable.gpu else 'NVIDIA GPU'} could use "
                    "the CUDA build. To switch, run: "
                    + setup_command("--install-riboloop", "--torch", "cuda")
                )
        return
    uv = uv_program()
    files = None
    if wheelhouse is not None:
        _manifest, files = wheelhouse_lock(wheelhouse)
    try:
        choice = tb.choose(os_name, machine, report, requested)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    current = tb.installed_version(venv) if runtime_ready(root) else None
    if wheelhouse is not None:
        held = f"The wheelhouse holds the {choice.build.upper()} build."
        reason = (
            held if choice.reason.startswith("You chose") else f"{held} {choice.reason}"
        )
        choice = replace(choice, reason=reason)
    print(tb.consent_text(os_name, machine, choice, wheelhouse))
    if current is not None:
        print(
            f"Installed now: PyTorch {current}. Setup builds the new environment "
            "first and removes the old one only once the new one works."
        )
    other = choice.build == "cuda" and wheelhouse is None and requested == "auto"
    prompt = (
        "Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel] "
        if other
        else f"Install {tb.label(os_name, choice.build)}? [y/N] "
    )
    answer = ask(prompt).strip().lower()
    if other and answer in {"c", "cpu"}:
        choice = tb.choose(os_name, machine, report, "cpu")
        print(tb.consent_text(os_name, machine, choice))
    elif answer not in {"y", "yes"}:
        raise SystemExit("Setup cancelled; nothing was downloaded or changed.")
    if venv.exists():
        try:
            venv.rename(previous)
        except OSError as exc:
            raise SystemExit(
                f"Setup cannot replace the RiboLoop environment ({exc}). It is probably "
                "in use: close Studio and any job using RiboLoop, then run setup again. "
                "Nothing was changed."
            ) from exc
    try:
        create_runtime(uv, root, choice, wheelhouse, files)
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
    root = data_root()
    resources = [
        (repo, revision, files)
        for repo, revision, files in (
            (MODEL, MODEL_REVISION, MODEL_FILES),
            (HEADS, HEAD_REVISION, HEAD_FILES),
        )
        if not all((root / revision / item).is_file() for item in files)
    ]
    requested = args.torch
    if args.wheelhouse is not None:
        requested = wheelhouse_build(args.wheelhouse)
    if not resources and runtime_kept(root, requested):
        # Nothing to download or install: no licence question.
        ensure_runtime(root, args.torch, args.wheelhouse)
        print(f"RiboLoop is already set up; nothing was downloaded. Resources: {root}")
        return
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
    ensure_runtime(root, args.torch, args.wheelhouse)
    for repo, revision, files in resources:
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


def download(url: str, target: Path, attempts: int = 6) -> None:
    """Fetch url into target. Within this call, an interrupted file of stated length is
    resumed; one without a stated length (GitHub's generated archives) starts again."""
    import http.client
    import time
    import urllib.error
    import urllib.request

    have, length = 0, None
    for attempt in range(attempts):
        headers: dict[str, str] = (
            {"Range": f"bytes={have}-"} if have and length is not None else {}
        )
        if not headers:
            have = 0
        try:
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=60) as response:
                if headers and response.status != 206:
                    have = 0  # the server sent the whole file again
                if not have:
                    stated = response.headers.get("Content-Length")
                    length = int(stated) if stated is not None else None
                with target.open("ab" if have else "wb") as out:
                    while block := response.read(1 << 20):
                        out.write(block)
                        have += len(block)
            if length is None or have == length:
                return
        except urllib.error.HTTPError as exc:
            have = 0  # including 416: start again rather than trust the partial file
            if attempt == attempts - 1:
                raise SystemExit(f"Could not download {target.name}: {exc}") from exc
        except (OSError, http.client.HTTPException) as exc:
            if attempt == attempts - 1:
                raise SystemExit(f"Could not download {target.name}: {exc}") from exc
        time.sleep(2**attempt)
    raise SystemExit(
        f"Could not download {target.name}: incomplete after {attempts} tries"
    )


def prepare_wheelhouse(argv: Sequence[str] = ()) -> None:
    """Download one build's locked files, to install where there is no network."""
    parser = argparse.ArgumentParser(
        prog="--riboloop-wheelhouse",
        description="Download the RiboLoop provider's locked files for one PyTorch "
        "build into a new folder, for --install-riboloop --wheelhouse on a computer "
        "without network access.",
    )
    parser.add_argument("directory", type=Path)
    parser.add_argument("--torch", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument(
        "--target",
        choices=sorted(TARGET_NAMES),
        help="the computer that will install from the folder (default: this one)",
    )
    args = parser.parse_args(list(argv))
    folder: Path = args.directory
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        raise SystemExit(f"{folder} is not an empty folder; name a new one.")
    os_name, machine = TARGET_NAMES[args.target] if args.target else tb.system()
    if args.torch != "auto":
        where = "this computer" if args.target is None else args.target
        reason = f"You chose the {args.torch.upper()} build for {where}."
        choice = tb.Choice(args.torch, reason, None, None)
    elif args.target is None:
        report = None if os_name == "Darwin" else tb.nvidia_smi()
        choice = tb.choose(os_name, machine, report)
    else:
        raise SystemExit("For another computer, name the build: --torch cpu or cuda.")
    if (os_name, machine, choice.build) not in tb.TARGETS:
        raise SystemExit(
            f"Studio has no {choice.build} build for {os_name} on {machine}."
        )
    lock = tb.lock_path(os_name, machine, choice.build)
    entries = tb.read_lock(lock, choice.build)
    print(tb.consent_text(os_name, machine, choice))
    if input("Download these files? [y/N] ").strip().lower() not in {"y", "yes"}:
        return
    folder.mkdir(parents=True, exist_ok=True)
    total = 0
    for entry in entries:
        target = folder / entry.filename
        for _ in range(2):  # a second, whole download if the first does not match
            download(entry.url, target)
            if tb.file_sha256(target) == entry.sha256:
                break
        else:
            target.unlink()
            raise SystemExit(
                f"{entry.filename} does not match the hash its lock records."
            )
        total += target.stat().st_size
        print(f"  {entry.filename}", flush=True)
    shutil.copyfile(lock, folder / tb.WHEELHOUSE_LOCK)
    manifest = {
        "riboloop_revision": RUNTIME_REVISION,
        "system": os_name,
        "machine": machine,
        "build": choice.build,
        "lock": tb.WHEELHOUSE_LOCK,
        "lock_sha256": tb.file_sha256(folder / tb.WHEELHOUSE_LOCK),
    }
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(
        json.dumps(manifest, indent=1) + "\n", encoding="utf-8"
    )
    print(
        f"Wheelhouse ready: {len(entries)} files, {total / 1e9:.2f} GB, in {folder}. "
        "Copy this folder to the other computer and run setup there with "
        "--wheelhouse FOLDER."
    )


@lru_cache(maxsize=4)
def _probe_devices(
    python: Path, exists: bool, build: tuple[str | None, int | None]
) -> tuple[tuple[str, str], ...]:
    """The devices PyTorch sees; ``build`` (version, record time) keys a switch apart."""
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
    root = data_root()
    python = python_path(root)
    venv = root / RUNTIME_REVISION
    try:
        record = (venv / tb.RECORD).stat().st_mtime_ns
    except OSError:
        record = None
    build = (tb.installed_version(venv), record)
    try:
        return dict(_probe_devices(python, python.is_file(), build))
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

"""One separately installed RiboLoop CPU prediction workflow."""

import json
import os
import shlex
import subprocess
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from isd_studio.core.provider import JsonValue, Provider, RunRequest, RunResult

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


def external_env() -> dict[str, str]:
    env = os.environ.copy()
    # PyInstaller's library paths belong to its embedded Python, not to the provider.
    if getattr(sys, "frozen", False):
        bundle = Path(getattr(sys, "_MEIPASS", ""))
        for key in ("PATH", "DYLD_LIBRARY_PATH"):
            if key in env:
                env[key] = os.pathsep.join(
                    entry
                    for entry in env[key].split(os.pathsep)
                    if entry and not Path(entry).is_relative_to(bundle)
                )
        for key in ("LD_LIBRARY_PATH", "LIBPATH"):
            original = env.pop(key + "_ORIG", None)
            if original is None:
                env.pop(key, None)
            else:
                env[key] = original
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    return env


@contextmanager
def external_dll_search() -> Iterator[None]:
    # PyInstaller sets the Windows DLL directory on the process. Children inherit
    # it independently of their environment. Reset it only while creating them.
    if sys.platform == "win32" and getattr(sys, "frozen", False):
        import ctypes

        set_dir = ctypes.windll.kernel32.SetDllDirectoryW
        if not set_dir(None):
            raise ctypes.WinError()
        try:
            yield
        finally:
            if not set_dir(str(getattr(sys, "_MEIPASS", ""))):
                raise ctypes.WinError()
    else:
        yield


def stop_predictions() -> None:
    global _closing
    with _worker_lock:
        _closing = True
        if _active is not None and _active.poll() is None:
            _active.kill()
            _active.wait(timeout=3)


def ensure_runtime(root: Path) -> None:
    import shutil

    uv = shutil.which("uv")
    if uv is None:
        raise SystemExit(
            "Install uv from https://docs.astral.sh/uv/ and run this command again."
        )
    root.mkdir(parents=True, exist_ok=True)
    env = external_env()
    python = python_path(root)
    with external_dll_search():
        if not python.exists():
            subprocess.run(
                [uv, "venv", "--python", "3.11", str(root / RUNTIME_REVISION)],
                check=True,
                env=env,
            )
        subprocess.run(
            [
                uv,
                "pip",
                "install",
                "--python",
                str(python),
                "--torch-backend",
                "cpu",
                f"riboloop @ https://github.com/mbzuai-pai/RiboLoop/archive/{RUNTIME_REVISION}.tar.gz",
                "torch==2.9.1",
                "transformers==4.57.6",
            ],
            check=True,
            env=env,
        )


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


def install() -> None:
    print(
        "Optional RiboLoop provider for noncommercial use.\n"
        "Code: PolyForm Noncommercial 1.0.0 — https://github.com/mbzuai-pai/RiboLoop/blob/"
        f"{RUNTIME_REVISION}/LICENSE\n"
        f"Model and head: CC BY-NC 4.0 — https://huggingface.co/{MODEL} "
        f"and https://huggingface.co/{HEADS}\n"
        "Installation downloads the upstream runtime, CPU PyTorch, one checkpoint and one head."
    )
    if input(
        "Download these separately licensed resources? [y/N] "
    ).strip().lower() not in {"y", "yes"}:
        return
    root = data_root()
    ensure_runtime(root)
    for repo, revision, files in (
        (MODEL, MODEL_REVISION, MODEL_FILES),
        (HEADS, HEAD_REVISION, HEAD_FILES),
    ):
        download_files(root, repo, revision, root / revision, list(files))
    if not ready(root):
        raise RuntimeError(
            "RiboLoop setup did not produce the required files. Run setup again."
        )
    print(f"RiboLoop is ready for offline prediction. Resources: {root}")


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

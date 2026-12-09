"""Which PyTorch build the RiboLoop provider environment gets (validation finding D12).

Setup chooses the build itself, from what ``nvidia-smi`` reports:

- macOS: PyTorch's standard build, which runs on the CPU and the Apple GPU (MPS).
- Linux and Windows: the CUDA build (PyTorch 2.9.1 with CUDA 12.8) when an NVIDIA GPU
  that build has code for is present with a driver NVIDIA supports for CUDA 12; the CPU
  build otherwise. The check after installation, that PyTorch computes on that GPU,
  decides whether the CUDA build is kept.

Other GPUs (AMD, Intel) are not used in this version. The user can always choose the
CPU build. A later setup never switches builds on its own: the provider status says when
a usable NVIDIA GPU sits unused and gives the command that switches.

Every build is installed from a committed lock (``locks/<system>-<machine>-<build>.txt``,
written by packaging/lock_provider.py): one ``name @ https://… --hash=sha256:…`` line per
file, installed with ``uv pip install --no-index --no-deps --require-hashes`` and
``--no-config``, so nothing is resolved at install time and no index, configuration
file or ``UV_*`` setting can change what is installed.

This module decides, describes and checks; ``riboloop.ensure_runtime`` installs.
"""

import hashlib
import json
import os
import platform
import re
import subprocess
import time
import urllib.parse
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

Build = Literal["cpu", "cuda"]

PYTHON = "3.11"
TORCH = "2.9.1"
TRANSFORMERS = "4.57.6"
RIBOLOOP_SOURCE = "https://github.com/mbzuai-pai/RiboLoop/archive/{revision}.tar.gz"
# The oldest uv setup accepts: the version Studio's CI pins and setup was tested with.
# Setup uses only long-standing, stable options (no preview features).
MIN_UV = (0, 11, 2)
# UV_* variables setup passes on to uv; every other one is removed, so none can add an
# index, skip hash checks or add constraints.
UV_KEEP = ("UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR", "UV_NATIVE_TLS", "UV_HTTP_TIMEOUT")
# The one CUDA build Studio installs. Its wheels depend on the CUDA 12.8 Update 1
# runtime (nvidia-cuda-runtime-cu12 12.8.90 on Linux).
CUDA_BACKEND = "cu128"
CUDA_VERSION = "12.8"
# NVIDIA's minimum driver for CUDA 12.x minor version compatibility: ">= 525" in Table 1
# of https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html
# (page last updated 2026-11-11, read 2026-12-10). It is a driver branch, the same for
# Linux, Windows and WSL 2, where nvidia-smi reports the Windows driver. Minor version
# compatibility excludes code that needs PTX compiled by the driver; the pinned build
# carries machine code for every architecture it lists and no PTX.
MIN_DRIVER_BRANCH = 525
DRIVER_SOURCE = (
    "https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html"
)
# GPU architectures (compute capabilities) the pinned CUDA build carries code for, from
# PyTorch v2.9.1's build scripts: .ci/manywheel/build_cuda.sh (Linux x86_64),
# .ci/pytorch/windows/cuda128.bat (Windows) and .ci/aarch64_linux/aarch64_ci_build.sh
# (Linux ARM). A GPU runs code built for its own major version and an equal or lower
# minor version, so 8.6 also covers 8.9 (Ada) and 12.0 covers 12.1.
CUDA_ARCHITECTURES = {
    ("Linux", "x86_64"): ("7.0", "7.5", "8.0", "8.6", "9.0", "10.0", "12.0"),
    ("Windows", "AMD64"): ("7.0", "7.5", "8.0", "8.6", "9.0", "10.0", "12.0"),
    ("Linux", "aarch64"): ("8.0", "9.0", "10.0", "12.0"),
}
# Platforms the provider supports, as uv names them for resolving another platform.
UV_PLATFORMS = {
    ("Darwin", "arm64"): "aarch64-apple-darwin",
    ("Linux", "x86_64"): "x86_64-manylinux_2_28",
    ("Linux", "aarch64"): "aarch64-manylinux_2_28",
    ("Windows", "AMD64"): "x86_64-pc-windows-msvc",
}
TARGETS: list[tuple[str, str, Build]] = [
    *((system, machine, "cpu") for system, machine in UV_PLATFORMS),
    *((system, machine, "cuda") for system, machine in CUDA_ARCHITECTURES),
]
LOCKS = Path(__file__).with_name("locks")
LOCK_LINE = re.compile(
    r"^(?P<name>[a-z0-9][a-z0-9._-]*) @ (?P<url>https://\S+) "
    r"--hash=sha256:(?P<sha256>[0-9a-f]{64})$"
)
# Everything setup downloads for each build (RiboLoop, PyTorch, Transformers and their
# dependencies), in bytes, measured from the committed locks with
# packaging/measure_torch_downloads.py on 2026-12-10.
DOWNLOAD_BYTES: dict[tuple[str, str, Build], int] = {
    ("Darwin", "arm64", "cpu"): 122719050,
    ("Linux", "x86_64", "cpu"): 236597495,
    ("Linux", "aarch64", "cpu"): 155161411,
    ("Windows", "AMD64", "cpu"): 156537512,
    ("Linux", "x86_64", "cuda"): 4111081170,
    ("Windows", "AMD64", "cuda"): 2907702394,
    ("Linux", "aarch64", "cuda"): 3690985201,
}
# The licences of the NVIDIA libraries the CUDA build downloads (the nvidia-* wheels and
# the CUDA libraries inside the Windows torch wheel): the CUDA EULA, and cuDNN's own.
# The space the same packages take once installed (their wheels' uncompressed contents).
INSTALLED_BYTES: dict[tuple[str, str, Build], int] = {
    ("Darwin", "arm64", "cpu"): 498592305,
    ("Linux", "x86_64", "cpu"): 868726566,
    ("Linux", "aarch64", "cpu"): 605354552,
    ("Windows", "AMD64", "cpu"): 577550679,
    ("Linux", "x86_64", "cuda"): 7101900614,
    ("Windows", "AMD64", "cuda"): 4673990933,
    ("Linux", "aarch64", "cuda"): 6238103701,
}
NVIDIA_TERMS = "https://docs.nvidia.com/cuda/eula/index.html"
CUDNN_TERMS = "https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html"
RECORD = "torch-build.json"
WHEELHOUSE_MANIFEST = "riboloop-wheelhouse.json"
WHEELHOUSE_LOCK = "riboloop-lock.txt"
NO_NVIDIA = (
    "No NVIDIA GPU was found, so Studio uses the CPU build on this machine. This "
    "version uses only NVIDIA GPUs (CUDA) and Apple GPUs; other GPUs, such as AMD or "
    "Intel ones, are not used."
)
MACOS = (
    "On macOS, Studio installs PyTorch's standard build, which runs on the CPU and the "
    "Apple GPU (MPS)."
)
EARLIER = (
    "Installed by an earlier version of Studio, which installed the CPU build on every "
    "system."
)
EARLIER_MACOS = (
    "Installed by an earlier version of Studio; on macOS that is the same standard "
    "build Studio installs now."
)


@dataclass(frozen=True)
class Gpu:
    name: str
    driver: str
    compute_capability: str | None
    index: int | None = None  # nvidia-smi's index, which is PCI bus order
    bus_id: str | None = None


@dataclass(frozen=True)
class NvidiaReport:
    """What nvidia-smi said: the GPUs it lists, or why it failed."""

    gpus: tuple[Gpu, ...]
    error: str | None = None
    wsl: bool = False  # in WSL 2, nvidia-smi reports the Windows driver


@dataclass(frozen=True)
class Choice:
    build: Build
    reason: str
    gpu: Gpu | None  # the NVIDIA GPU the CUDA build is for, whichever build is chosen
    problem: str | None  # why no NVIDIA GPU here qualifies for the CUDA build
    warning: str | None = None  # an explicit --torch cuda below the driver minimum


@dataclass(frozen=True)
class LockEntry:
    name: str
    url: str
    sha256: str

    @property
    def filename(self) -> str:
        return urllib.parse.unquote(self.url.rsplit("/", 1)[-1])

    @property
    def is_source(self) -> bool:
        return not self.filename.endswith(".whl")


def system() -> tuple[str, str]:
    """This machine as (platform.system(), platform.machine())."""
    machine = platform.machine()
    return platform.system(), "AMD64" if machine.lower() == "amd64" else machine


def in_wsl() -> bool:
    """Whether this is Linux inside WSL 2, which uses the Windows NVIDIA driver."""
    try:
        release = Path("/proc/sys/kernel/osrelease").read_text().lower()
    except OSError:
        return False
    return "microsoft" in release or "wsl" in release


def backend(build: Build) -> str:
    """The uv ``--torch-backend`` a build's lock is resolved with."""
    return CUDA_BACKEND if build == "cuda" else "cpu"


def requirements(revision: str) -> list[str]:
    """The provider's pinned requirements, which the locks resolve per target."""
    return [
        f"riboloop @ {RIBOLOOP_SOURCE.format(revision=revision)}",
        f"torch=={TORCH}",
        f"transformers=={TRANSFORMERS}",
    ]


def uv_environment(base: dict[str, str] | None = None) -> dict[str, str]:
    """``base`` (default: this process's environment) without uv settings but UV_KEEP."""
    env = dict(os.environ if base is None else base)
    return {k: v for k, v in env.items() if not k.startswith("UV_") or k in UV_KEEP}


def uv_version(uv: str) -> tuple[int, ...]:
    done = subprocess.run(
        [uv, "--version"], capture_output=True, text=True, check=True, timeout=30
    )
    return version_key(done.stdout.split()[1])


def check_uv(uv: str) -> None:
    """Refuse a uv older than MIN_UV, saying how to update it."""
    found = uv_version(uv)
    if found < MIN_UV:
        needed = ".".join(map(str, MIN_UV))
        raise SystemExit(
            f"Setup needs uv {needed} or newer; this is uv "
            f"{'.'.join(map(str, found))}. Update it (`uv self update`, or reinstall "
            "from https://docs.astral.sh/uv/) and run setup again."
        )


def lock_path(os_name: str, machine: str, build: Build) -> Path:
    return LOCKS / f"{os_name}-{machine}-{build}.txt".lower()


def read_lock(path: Path, build: Build | None = None) -> list[LockEntry]:
    """A lock's files, each with an https URL and a SHA-256; anything else is an error."""
    entries = []
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        match = LOCK_LINE.match(line)
        if match is None:
            raise ValueError(
                f"{path.name}, line {number}: expected 'name @ https://… "
                "--hash=sha256:…' with a SHA-256 for every file"
            )
        entries.append(LockEntry(match["name"], match["url"], match["sha256"]))
    names = [e.name for e in entries]
    if len(set(names)) != len(names):
        raise ValueError(f"{path.name} lists a package twice")
    missing = {"riboloop", "torch", "transformers", "hatchling"} - set(names)
    if missing:
        raise ValueError(f"{path.name} lacks {', '.join(sorted(missing))}")
    if [e.name for e in entries if e.is_source] != ["riboloop"]:
        raise ValueError(
            f"{path.name}: every file but the RiboLoop source must be a wheel"
        )
    torch = next(e for e in entries if e.name == "torch").filename
    if build is not None and ("+cu" in torch) != (build == "cuda"):
        raise ValueError(f"{path.name} holds {torch}, not the {build} build")
    return entries


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split(".") if part.isdigit())


def parse_nvidia_smi(output: str, with_capability: bool = True) -> tuple[Gpu, ...]:
    """GPUs from ``--query-gpu=index,pci.bus_id,name,driver_version[,compute_cap]``."""
    gpus = []
    for line in output.splitlines():
        fields = [f.strip() for f in line.split(",")]
        if len(fields) < (5 if with_capability else 4):
            continue
        capability = fields[-1] if with_capability else None
        if capability is not None and not capability[:1].isdigit():
            capability = None  # "[N/A]" or similar
        driver = fields[-2] if with_capability else fields[-1]
        name = ", ".join(fields[2 : -2 if with_capability else -1])
        index = int(fields[0]) if fields[0].isdigit() else None
        gpus.append(Gpu(name, driver, capability, index, fields[1] or None))
    return tuple(gpus)


def nvidia_smi_locations() -> tuple[list[Path], str]:
    """Where the NVIDIA driver installs nvidia-smi on this system, and its file name."""
    if os.name == "nt":
        windows = Path(os.environ.get("SystemRoot", r"C:\Windows"))
        return [
            windows / "System32" / "nvidia-smi.exe",
            Path(r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"),
        ], "nvidia-smi.exe"
    return [
        Path("/usr/bin/nvidia-smi"),
        Path("/usr/lib/wsl/lib/nvidia-smi"),
    ], "nvidia-smi"


def nvidia_smi_program() -> str | None:
    """nvidia-smi from the system's own folders first; never from the working folder."""
    fixed, name = nvidia_smi_locations()
    for candidate in fixed:
        if candidate.is_file():
            return str(candidate)
    here = Path.cwd().resolve()
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        if not folder or not os.path.isabs(folder):
            continue  # an empty or relative entry names the working folder
        try:
            if Path(folder).resolve() == here:
                continue
        except OSError:
            continue
        candidate = Path(folder) / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def nvidia_smi(run: Any = subprocess.run) -> NvidiaReport | None:
    """Ask nvidia-smi for the NVIDIA GPUs; None when it is not installed."""
    program = nvidia_smi_program()
    if program is None:
        return None
    wsl = in_wsl()
    done: Any = None
    # compute_cap is unknown to drivers older than about 510; ask without it then.
    for with_capability in (True, False):
        fields = "index,pci.bus_id,name,driver_version" + (
            ",compute_cap" if with_capability else ""
        )
        try:
            done = run(
                [program, f"--query-gpu={fields}", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return NvidiaReport((), f"nvidia-smi did not run: {exc}", wsl)
        if done.returncode == 0:
            return NvidiaReport(
                parse_nvidia_smi(done.stdout, with_capability), None, wsl
            )
    message = ((done.stdout or "") + (done.stderr or "")).strip().splitlines()
    return NvidiaReport((), message[0] if message else f"exit {done.returncode}", wsl)


_cached: tuple[float, NvidiaReport | None] | None = None


def nvidia_report(max_age: float = 60.0) -> NvidiaReport | None:
    """nvidia-smi's answer, asked at most once a minute (provider status is polled)."""
    global _cached
    if _cached is None or time.monotonic() - _cached[0] > max_age:
        _cached = (time.monotonic(), nvidia_smi())
    return _cached[1]


def supported(capability: str | None, architectures: tuple[str, ...]) -> bool:
    if capability is None:
        return True  # unknown: the check after installation decides
    major, _, minor = capability.partition(".")
    return any(
        arch.split(".")[0] == major and int(arch.split(".")[1]) <= int(minor or 0)
        for arch in architectures
    )


def driver_ok(driver: str) -> bool:
    branch = version_key(driver)[:1]
    return bool(branch) and branch[0] >= MIN_DRIVER_BRANCH


def driver_text(gpu: Gpu, wsl: bool) -> str:
    where = " (the Windows driver, as WSL reports it)" if wsl else ""
    return f"NVIDIA driver {gpu.driver}{where}"


def cuda_fit(
    os_name: str, machine: str, report: NvidiaReport | None
) -> tuple[Gpu | None, str | None, Gpu | None]:
    """A GPU the CUDA build can use; else why not, and a GPU held back only by its driver."""
    architectures = CUDA_ARCHITECTURES.get((os_name, machine))
    if architectures is None:
        return (
            None,
            (
                f"PyTorch {TORCH} has no CUDA build for {os_name} on {machine}, so Studio "
                "uses the CPU build on this machine."
            ),
            None,
        )
    if report is None or (not report.gpus and report.error is None):
        return None, NO_NVIDIA, None
    if report.error is not None:
        return (
            None,
            (
                f"nvidia-smi could not read the NVIDIA driver ({report.error}), so Studio "
                f"installs the CPU build. To use an NVIDIA GPU, install or repair its "
                f"driver (branch {MIN_DRIVER_BRANCH} or newer), then run setup with "
                "--torch cuda."
            ),
            None,
        )
    problems = []
    old_driver = None
    for gpu in report.gpus:
        if not supported(gpu.compute_capability, architectures):
            problems.append(
                f"The {gpu.name} (compute capability {gpu.compute_capability}) is "
                f"older than Studio's CUDA build supports ({architectures[0]} and "
                "newer)."
            )
        elif not driver_ok(gpu.driver):
            old_driver = old_driver or gpu
            problems.append(
                f"The {gpu.name} has {driver_text(gpu, report.wsl)}; NVIDIA supports "
                f"CUDA {CUDA_VERSION.split('.')[0]}, which Studio's CUDA build uses, "
                f"from driver branch {MIN_DRIVER_BRANCH}. Update the driver, then run "
                "setup with --torch cuda; --torch cuda also tries the CUDA build with "
                "this driver and keeps it only if PyTorch can compute on the GPU."
            )
        else:
            return gpu, None, None
    text = " ".join(dict.fromkeys(problems)) + " Studio installs the CPU build."
    return None, text, old_driver


def choose(
    os_name: str,
    machine: str,
    report: NvidiaReport | None,
    requested: Literal["auto", "cpu", "cuda"] = "auto",
) -> Choice:
    """The build setup installs; ``requested`` is the user's ``--torch`` choice."""
    if os_name == "Darwin":
        if requested == "cuda":
            raise ValueError(
                "The CUDA build is for NVIDIA GPUs on Linux and Windows. "
                + MACOS
                + " Run setup without --torch cuda."
            )
        return Choice("cpu", MACOS, None, None)
    gpu, problem, old_driver = cuda_fit(os_name, machine, report)
    if requested == "cpu":
        unused = f" The {gpu.name} is not used." if gpu else ""
        return Choice("cpu", "You chose the CPU build." + unused, gpu, problem)
    wsl = report is not None and report.wsl
    if gpu is not None:
        reason = (
            f"Found the {gpu.name} with {driver_text(gpu, wsl)}, which supports "
            f"Studio's CUDA build (CUDA {CUDA_VERSION})."
        )
        return Choice("cuda", reason, gpu, None)
    if requested == "cuda" and old_driver is not None:
        warning = (
            f"Warning: the {old_driver.name} has {driver_text(old_driver, wsl)}, older "
            f"than branch {MIN_DRIVER_BRANCH}, NVIDIA's minimum for CUDA "
            f"{CUDA_VERSION.split('.')[0]}. Setup installs the CUDA build as you asked "
            "and keeps it only if PyTorch can then compute on the GPU."
        )
        reason = f"You chose the CUDA build for the {old_driver.name}."
        return Choice("cuda", reason, old_driver, problem, warning)
    if requested == "cuda":
        raise ValueError(f"Studio cannot install the CUDA build here. {problem}")
    return Choice("cpu", problem or NO_NVIDIA, None, problem)


def amount(size: int) -> str:
    return f"about {size / 1e9:.1f} GB" if size >= 1e9 else f"about {size / 1e6:.0f} MB"


def size_text(os_name: str, machine: str, build: Build) -> str:
    """The download, and the disk space once installed, of a build on a system."""
    download = DOWNLOAD_BYTES.get((os_name, machine, build))
    installed = INSTALLED_BYTES.get((os_name, machine, build))
    if download is None:
        return "size not measured for this system"
    text = f"{amount(download)} to download"
    return text if installed is None else f"{text}, {amount(installed)} once installed"


def label(os_name: str, build: Build) -> str:
    if build == "cuda":
        return f"PyTorch {TORCH} with CUDA {CUDA_VERSION}"
    if os_name == "Darwin":
        return f"PyTorch {TORCH} for macOS (CPU and Apple GPU)"
    return f"PyTorch {TORCH}, CPU only"


def consent_text(
    os_name: str, machine: str, choice: Choice, wheelhouse: Path | None = None
) -> str:
    """What setup shows, and asks about, before it installs a build: on every path."""
    lines = [f"PyTorch build: {label(os_name, choice.build)}.", f"Why: {choice.reason}"]
    if choice.warning:
        lines.append(choice.warning)
    size = size_text(os_name, machine, choice.build)
    if wheelhouse is not None:
        installed = INSTALLED_BYTES.get((os_name, machine, choice.build))
        lines.append(
            f"Source: the wheelhouse {wheelhouse}; nothing is downloaded."
            + (f" It takes {amount(installed)} once installed." if installed else "")
        )
    else:
        lines.append(
            f"Size: {size} (PyTorch, Transformers, the RiboLoop runtime and their "
            "dependencies, from the PyTorch and Python package indexes and GitHub)."
        )
    if choice.build == "cuda":
        if wheelhouse is None:
            lines.append(
                f"The CPU build instead: {size_text(os_name, machine, 'cpu')}."
            )
        lines.append(
            "The CUDA build includes NVIDIA's CUDA libraries (CUDA runtime, cuBLAS, "
            "cuDNN, NCCL and others), which NVIDIA licenses under its own terms: the "
            f"CUDA Toolkit licence ({NVIDIA_TERMS}) and the cuDNN licence "
            f"({CUDNN_TERMS}). Installing them means accepting those terms. Studio does "
            "not include or redistribute them."
        )
    elif choice.gpu is not None and wheelhouse is None:
        lines.append(
            f"The CUDA build instead: {size_text(os_name, machine, 'cuda')}, for the "
            f"{choice.gpu.name}."
        )
    return "\n".join(lines)


def site_packages(venv: Path) -> Path:
    return venv / (
        "Lib/site-packages" if os.name == "nt" else f"lib/python{PYTHON}/site-packages"
    )


def installed_version(venv: Path) -> str | None:
    """The installed torch version, local label included (2.9.1+cu128), from its metadata."""
    found = sorted(site_packages(venv).glob("torch-*.dist-info"))
    return found[0].name[len("torch-") : -len(".dist-info")] if found else None


def build_of(version: str) -> Build:
    return "cuda" if "+cu" in version else "cpu"


def read_record(venv: Path) -> dict[str, Any]:
    try:
        record = json.loads((venv / RECORD).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}


def write_record(venv: Path, record: dict[str, Any]) -> None:
    (venv / RECORD).write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")


def gpu_json(gpu: Gpu | None) -> dict[str, Any] | None:
    return asdict(gpu) if gpu is not None else None

"""Which PyTorch build the RiboLoop provider environment gets (validation finding D12).

Setup chooses the build itself, from what ``nvidia-smi`` reports, and installs it with an
explicit uv backend, never uv's automatic choice (which can also pick ROCm or XPU builds
that Studio does not use, and which cannot be shown to the user before it installs):

- macOS: PyTorch's standard build, which runs on the CPU and the Apple GPU (MPS).
- Linux and Windows: the CUDA build (PyTorch 2.9.1 with CUDA 12.8) when an NVIDIA GPU
  that build has code for is present with a new enough driver; the CPU build otherwise.

Other GPUs (AMD, Intel) are not used in this version. The user can always choose the
CPU build. A later setup never switches builds on its own: the provider status says when
a usable NVIDIA GPU sits unused and gives the command that switches.

This module only decides and describes; ``riboloop.ensure_runtime`` installs.
"""

import json
import os
import platform
import shutil
import subprocess
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

Build = Literal["cpu", "cuda"]

PYTHON = "3.11"
TORCH = "2.9.1"
TRANSFORMERS = "4.57.6"
RIBOLOOP_SOURCE = "https://github.com/mbzuai-pai/RiboLoop/archive/{revision}.tar.gz"
# The one CUDA build Studio installs. Its wheels depend on the CUDA 12.8 Update 1
# runtime (nvidia-cuda-runtime-cu12 12.8.90 on Linux).
CUDA_BACKEND = "cu128"
CUDA_VERSION = "12.8"
# NVIDIA's minimum driver for CUDA 12.8 Update 1, from the CUDA Toolkit release notes,
# table "Corresponding Driver Versions" (x86_64; NVIDIA lists the same branch for ARM).
MIN_DRIVER = {"Linux": "570.124.06", "Windows": "572.61"}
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
# Everything setup downloads for each build (RiboLoop, PyTorch, Transformers and their
# dependencies), in bytes, measured with packaging/measure_torch_downloads.py on 2026-12-09.
DOWNLOAD_BYTES: dict[tuple[str, str, Build], int] = {
    ("Darwin", "arm64", "cpu"): 122464761,
    ("Linux", "x86_64", "cpu"): 236350027,
    ("Linux", "aarch64", "cpu"): 154907122,
    ("Windows", "AMD64", "cpu"): 156283223,
    ("Linux", "x86_64", "cuda"): 4110833702,
    ("Windows", "AMD64", "cuda"): 2907448105,
    ("Linux", "aarch64", "cuda"): 3690730912,
}
# The licences of the NVIDIA libraries the CUDA build downloads (the nvidia-* wheels and
# the CUDA libraries inside the Windows torch wheel): the CUDA EULA, and cuDNN's own.
# The space the same packages take once installed (their wheels' uncompressed contents).
INSTALLED_BYTES: dict[tuple[str, str, Build], int] = {
    ("Darwin", "arm64", "cpu"): 497739119,
    ("Linux", "x86_64", "cpu"): 867939781,
    ("Linux", "aarch64", "cpu"): 604501366,
    ("Windows", "AMD64", "cpu"): 576697493,
    ("Linux", "x86_64", "cuda"): 7101113829,
    ("Windows", "AMD64", "cuda"): 4673137747,
    ("Linux", "aarch64", "cuda"): 6237250515,
}
NVIDIA_TERMS = "https://docs.nvidia.com/cuda/eula/index.html"
CUDNN_TERMS = "https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html"
RECORD = "torch-build.json"
WHEELHOUSE_MANIFEST = "riboloop-wheelhouse.json"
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


@dataclass(frozen=True)
class NvidiaReport:
    """What nvidia-smi said: the GPUs it lists, or why it failed."""

    gpus: tuple[Gpu, ...]
    error: str | None = None


@dataclass(frozen=True)
class Choice:
    build: Build
    reason: str
    gpu: Gpu | None  # an NVIDIA GPU the CUDA build can use, whichever build is chosen
    problem: str | None  # why the NVIDIA GPU present cannot use the CUDA build


def system() -> tuple[str, str]:
    """This machine as (platform.system(), platform.machine())."""
    machine = platform.machine()
    return platform.system(), "AMD64" if machine.lower() == "amd64" else machine


def backend(build: Build) -> str:
    """The uv ``--torch-backend`` for a build."""
    return CUDA_BACKEND if build == "cuda" else "cpu"


def requirements(revision: str, wheelhouse: bool = False) -> list[str]:
    """The provider's pinned requirements; from a wheelhouse, RiboLoop is a built wheel."""
    riboloop = (
        "riboloop"
        if wheelhouse
        else f"riboloop @ {RIBOLOOP_SOURCE.format(revision=revision)}"
    )
    return [riboloop, f"torch=={TORCH}", f"transformers=={TRANSFORMERS}"]


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split(".") if part.isdigit())


def parse_nvidia_smi(output: str) -> tuple[Gpu, ...]:
    """GPUs from ``nvidia-smi --query-gpu=name,driver_version[,compute_cap]`` CSV."""
    gpus = []
    for line in output.splitlines():
        fields = [f.strip() for f in line.split(",")]
        if len(fields) < 2 or not fields[0]:
            continue
        capability = fields[2] if len(fields) > 2 else None
        if capability is not None and not capability[:1].isdigit():
            capability = None  # "[N/A]" or similar
        gpus.append(Gpu(fields[0], fields[1], capability))
    return tuple(gpus)


def nvidia_smi(run: Any = subprocess.run) -> NvidiaReport | None:
    """Ask nvidia-smi for the NVIDIA GPUs; None when it is not installed."""
    program = shutil.which("nvidia-smi")
    if program is None:
        return None
    # compute_cap is unknown to drivers older than about 510; ask without it then.
    done: Any = None
    for fields in ("name,driver_version,compute_cap", "name,driver_version"):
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
            return NvidiaReport((), f"nvidia-smi did not run: {exc}")
        if done.returncode == 0:
            return NvidiaReport(parse_nvidia_smi(done.stdout))
    message = ((done.stdout or "") + (done.stderr or "")).strip().splitlines()
    return NvidiaReport((), message[0] if message else f"exit {done.returncode}")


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


def cuda_fit(
    os_name: str, machine: str, report: NvidiaReport | None
) -> tuple[Gpu | None, str | None]:
    """An NVIDIA GPU the CUDA build can use, or why there is none."""
    architectures = CUDA_ARCHITECTURES.get((os_name, machine))
    if architectures is None:
        return None, (
            f"PyTorch {TORCH} has no CUDA build for {os_name} on {machine}, so Studio "
            "uses the CPU build on this machine."
        )
    if report is None or (not report.gpus and report.error is None):
        return None, NO_NVIDIA
    needed = MIN_DRIVER[os_name]
    if report.error is not None:
        return None, (
            f"nvidia-smi could not read the NVIDIA driver ({report.error}), so Studio "
            f"installs the CPU build. To use an NVIDIA GPU, install or repair its "
            f"driver, version {needed} or newer, then run setup with --torch cuda."
        )
    problems = []
    for gpu in report.gpus:
        if version_key(gpu.driver) < version_key(needed):
            problems.append(
                f"The {gpu.name} has NVIDIA driver {gpu.driver}, and Studio's CUDA build "
                f"(CUDA {CUDA_VERSION}) needs driver {needed} or newer, so Studio "
                "installs the CPU build. To use the GPU, update the driver, then run "
                "setup with --torch cuda."
            )
        elif not supported(gpu.compute_capability, architectures):
            problems.append(
                f"The {gpu.name} (compute capability {gpu.compute_capability}) is "
                f"older than Studio's CUDA build supports ({architectures[0]} and "
                "newer), so Studio installs the CPU build."
            )
        else:
            return gpu, None
    return None, " ".join(dict.fromkeys(problems))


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
    gpu, problem = cuda_fit(os_name, machine, report)
    if requested == "cpu":
        unused = f" The {gpu.name} is not used." if gpu else ""
        return Choice("cpu", "You chose the CPU build." + unused, gpu, problem)
    if gpu is not None:
        reason = (
            f"Found the {gpu.name} with NVIDIA driver {gpu.driver}, which Studio's CUDA "
            f"build (CUDA {CUDA_VERSION}) supports."
        )
        return Choice("cuda", reason, gpu, None)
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
    """What setup shows before it downloads the provider environment."""
    lines = [
        f"PyTorch build: {label(os_name, choice.build)}.",
        f"Why: {choice.reason}",
    ]
    if wheelhouse is not None:
        lines.append(f"From the wheelhouse {wheelhouse}; nothing is downloaded.")
        return "\n".join(lines)
    lines.append(
        f"Size: {size_text(os_name, machine, choice.build)} (PyTorch, "
        "Transformers, the RiboLoop runtime and their dependencies)."
    )
    if choice.build == "cuda":
        lines += [
            f"The CPU build instead: {size_text(os_name, machine, 'cpu')}.",
            (
                "The CUDA build includes NVIDIA's CUDA libraries (CUDA runtime, cuBLAS, "
                "cuDNN, NCCL and others), which NVIDIA licenses under its own terms: "
                f"the CUDA Toolkit licence ({NVIDIA_TERMS}) and the cuDNN licence "
                f"({CUDNN_TERMS}). They are downloaded to this computer from the "
                "PyTorch and Python package indexes; Studio does not include or "
                "redistribute them."
            ),
        ]
    elif choice.gpu is not None:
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

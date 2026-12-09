"""Provider setup chooses the PyTorch build for the machine (issue #69, finding D12).

nvidia-smi, the network and the provider interpreter are replaced by stand-ins that
record what setup would run. One test runs the real uv against local files.
"""

import email.message
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import zipfile
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Self

import pytest

from isd_studio.providers import riboloop as rl
from isd_studio.providers import torch_build as tb

ADA = tb.Gpu(
    "NVIDIA RTX 5000 Ada Generation", "570.195.03", "8.9", 0, "00000000:01:00.0"
)
PASCAL = tb.Gpu("NVIDIA GeForce GTX 1080", "575.64.03", "6.1", 0, "00000000:02:00.0")
RIBOLOOP_URL = tb.RIBOLOOP_SOURCE.format(revision=rl.RUNTIME_REVISION)


def gpu(driver: str, capability: str = "8.0", name: str = "NVIDIA A100") -> tb.Gpu:
    return tb.Gpu(name, driver, capability, 0, "00000000:03:00.0")


# What nvidia-smi reports.


def test_nvidia_smi_csv_is_parsed() -> None:
    output = (
        "0, 00000000:01:00.0, NVIDIA RTX 5000 Ada Generation, 570.195.03, 8.9\n"
        "1, 00000000:81:00.0, Tesla K80, 470.256.02, [N/A]\n\n"
    )
    assert tb.parse_nvidia_smi(output) == (
        ADA,
        tb.Gpu("Tesla K80", "470.256.02", None, 1, "00000000:81:00.0"),
    )
    old = tb.parse_nvidia_smi("0, 00000000:04:00.0, Tesla P4, 450.80.02\n", False)
    assert old == (tb.Gpu("Tesla P4", "450.80.02", None, 0, "00000000:04:00.0"),)


def test_missing_nvidia_smi_means_no_nvidia_driver(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tb, "nvidia_smi_program", lambda: None)
    assert tb.nvidia_smi() is None


def test_old_driver_without_compute_cap_is_asked_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tb, "nvidia_smi_program", lambda: "/usr/bin/nvidia-smi")
    monkeypatch.setattr(tb, "in_wsl", lambda: False)
    asked: list[str] = []

    def run(argv: list[str], **_: Any) -> Any:
        asked.append(argv[1])
        if "compute_cap" in argv[1]:
            return SimpleNamespace(returncode=2, stdout="", stderr="Field invalid")
        out = "0, 00000000:04:00.0, Tesla P4, 450.80.02\n"
        return SimpleNamespace(returncode=0, stdout=out, stderr="")

    report = tb.nvidia_smi(run)
    assert report is not None and report.gpus[0].compute_capability is None
    assert asked == [
        "--query-gpu=index,pci.bus_id,name,driver_version,compute_cap",
        "--query-gpu=index,pci.bus_id,name,driver_version",
    ]


def test_nvidia_smi_that_cannot_reach_the_driver_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tb, "nvidia_smi_program", lambda: "/usr/bin/nvidia-smi")
    failed = (
        "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA "
        "driver. Make sure that the latest NVIDIA driver is installed and running.\n"
    )

    def run(*_: Any, **__: Any) -> Any:
        return SimpleNamespace(returncode=9, stdout=failed, stderr="")

    report = tb.nvidia_smi(run)
    assert report is not None and report.gpus == ()
    assert report.error is not None and report.error.startswith("NVIDIA-SMI has failed")


def executable(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return path


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_nvidia_smi_is_never_taken_from_the_working_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fixed = tmp_path / "system" / "nvidia-smi"
    monkeypatch.setattr(tb, "nvidia_smi_locations", lambda: ([fixed], "nvidia-smi"))
    planted = executable(tmp_path / "work" / "nvidia-smi")
    monkeypatch.chdir(planted.parent)
    # An empty entry, ".", and the working folder's absolute path all name it.
    monkeypatch.setenv("PATH", os.pathsep.join(["", ".", str(planted.parent)]))
    assert tb.nvidia_smi_program() is None
    elsewhere = executable(tmp_path / "opt" / "bin" / "nvidia-smi")
    monkeypatch.setenv("PATH", os.pathsep.join([".", str(elsewhere.parent)]))
    assert tb.nvidia_smi_program() == str(elsewhere)
    executable(fixed)  # the system location comes before PATH
    assert tb.nvidia_smi_program() == str(fixed)


# The choice: GPU and driver present, GPU without a usable driver, no GPU, CPU chosen.


def test_supported_gpu_and_driver_get_the_cuda_build() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)))
    assert choice.build == "cuda" and choice.gpu == ADA
    assert choice.problem is None and choice.warning is None
    assert "RTX 5000 Ada" in choice.reason and "570.195.03" in choice.reason


@pytest.mark.parametrize(
    ("os_name", "machine", "driver"),
    [
        ("Linux", "x86_64", "525.60.13"),  # NVIDIA's CUDA 12 minimum branch
        ("Linux", "x86_64", "535.183.01"),  # a common cluster driver
        ("Windows", "AMD64", "528.33"),
        ("Linux", "aarch64", "550.54.15"),
    ],
)
def test_drivers_from_branch_525_get_the_cuda_build(
    os_name: str, machine: str, driver: str
) -> None:
    choice = tb.choose(os_name, machine, tb.NvidiaReport((gpu(driver),)))
    assert choice.build == "cuda" and choice.warning is None


@pytest.mark.parametrize("driver", ["520.61.05", "470.256.02", "516.94"])
def test_driver_below_525_gets_the_cpu_build_and_names_the_branch_needed(
    driver: str,
) -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((gpu(driver),)))
    assert choice.build == "cpu" and choice.gpu is None
    assert f"NVIDIA driver {driver}" in choice.reason
    assert f"from driver branch {tb.MIN_DRIVER_BRANCH}" in choice.reason
    assert "--torch cuda" in choice.reason


def test_explicit_cuda_below_the_driver_minimum_proceeds_with_a_warning() -> None:
    old = gpu("520.61.05")
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((old,)), "cuda")
    assert choice.build == "cuda" and choice.gpu == old
    assert choice.warning is not None and "older than branch 525" in choice.warning
    text = tb.consent_text("Linux", "x86_64", choice)
    assert choice.warning in text and tb.NVIDIA_TERMS in text


def test_wsl_reports_the_windows_driver_against_the_same_branch() -> None:
    report = tb.NvidiaReport((gpu("572.61"),), None, wsl=True)
    choice = tb.choose("Linux", "x86_64", report)
    assert choice.build == "cuda"
    assert "the Windows driver, as WSL reports it" in choice.reason
    old = tb.NvidiaReport((gpu("516.94"),), None, wsl=True)
    assert tb.choose("Linux", "x86_64", old).build == "cpu"


def test_gpu_whose_driver_does_not_answer_gets_the_cpu_build() -> None:
    report = tb.NvidiaReport((), "NVIDIA-SMI has failed")
    choice = tb.choose("Linux", "x86_64", report)
    assert choice.build == "cpu" and "could not read the NVIDIA driver" in choice.reason
    with pytest.raises(ValueError, match="cannot install the CUDA build"):
        tb.choose("Linux", "x86_64", report, "cuda")


def test_gpu_older_than_the_cuda_build_gets_the_cpu_build() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((PASCAL,)))
    assert choice.build == "cpu"
    assert "compute capability 6.1" in choice.reason
    assert "7.0 and newer" in choice.reason
    with pytest.raises(ValueError, match="compute capability 6.1"):
        tb.choose("Linux", "x86_64", tb.NvidiaReport((PASCAL,)), "cuda")


@pytest.mark.parametrize(
    ("machine", "capability", "usable"),
    [
        ("x86_64", "8.9", True),  # Ada runs the 8.6 code
        ("x86_64", "12.1", True),
        ("x86_64", "7.0", True),
        ("x86_64", "11.0", False),
        ("x86_64", "6.1", False),
        ("aarch64", "9.0", True),
        ("aarch64", "7.5", False),
    ],
)
def test_compute_capabilities_follow_the_pinned_build(
    machine: str, capability: str, usable: bool
) -> None:
    report = tb.NvidiaReport((gpu("580.65.06", capability),))
    assert (tb.choose("Linux", machine, report).build == "cuda") is usable


@pytest.mark.parametrize("report", [None, tb.NvidiaReport(())])
def test_no_nvidia_gpu_gets_the_cpu_build_and_says_others_are_unused(
    report: tb.NvidiaReport | None,
) -> None:
    choice = tb.choose("Linux", "x86_64", report)
    assert choice.build == "cpu" and choice.reason == tb.NO_NVIDIA
    assert "AMD or Intel" in choice.reason
    with pytest.raises(ValueError, match="No NVIDIA GPU"):
        tb.choose("Linux", "x86_64", report, "cuda")


def test_the_cpu_build_can_be_chosen_with_a_usable_gpu() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)), "cpu")
    assert choice.build == "cpu" and choice.gpu == ADA
    assert choice.reason == f"You chose the CPU build. The {ADA.name} is not used."


def test_the_gpu_that_passes_selection_is_the_one_recorded() -> None:
    second = tb.Gpu(ADA.name, ADA.driver, "8.9", 1, "00000000:81:00.0")
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((PASCAL, second)))
    assert choice.build == "cuda" and choice.gpu == second


def test_macos_keeps_the_standard_build() -> None:
    choice = tb.choose("Darwin", "arm64", None)
    assert choice.build == "cpu" and "Apple GPU (MPS)" in choice.reason
    with pytest.raises(ValueError, match="for NVIDIA GPUs on Linux and Windows"):
        tb.choose("Darwin", "arm64", None, "cuda")


def test_systems_without_a_cuda_wheel_get_the_cpu_build() -> None:
    choice = tb.choose("Windows", "ARM64", tb.NvidiaReport((ADA,)))
    assert choice.build == "cpu" and "no CUDA build" in choice.reason


# The committed locks: every file pinned by URL and SHA-256.


@pytest.mark.parametrize("target", tb.TARGETS, ids="-".join)
def test_every_committed_lock_pins_every_file_by_hash(target: Any) -> None:
    os_name, machine, build = target
    path = tb.lock_path(os_name, machine, build)
    entries = tb.read_lock(path, build)
    assert all(e.url.startswith("https://") and len(e.sha256) == 64 for e in entries)
    lines = [
        line
        for line in path.read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]
    assert len(lines) == len(entries)
    assert all(" --hash=sha256:" in line for line in lines)
    riboloop = next(e for e in entries if e.name == "riboloop")
    assert riboloop.url == RIBOLOOP_URL and riboloop.is_source
    torch = next(e for e in entries if e.name == "torch")
    assert torch.filename.startswith(f"torch-{tb.TORCH}")
    assert ("+cu128" in torch.filename) is (build == "cuda")
    assert any(
        e.name == "transformers" and tb.TRANSFORMERS in e.filename for e in entries
    )
    assert all(e.is_source is (e.name == "riboloop") for e in entries)


@pytest.mark.parametrize(
    "line",
    [
        "torch @ https://x/torch-2.9.1-py3-none-any.whl",
        f"torch @ http://x/torch-2.9.1-py3-none-any.whl --hash=sha256:{'a' * 64}",
        f"torch @ https://x/torch-2.9.1-py3-none-any.whl --hash=sha256:{'a' * 63}",
        "torch==2.9.1",
    ],
)
def test_a_lock_line_without_https_url_and_hash_is_refused(
    tmp_path: Path, line: str
) -> None:
    lock = tmp_path / "lock.txt"
    lock.write_text(line + "\n")
    with pytest.raises(ValueError, match="with a SHA-256 for every file"):
        tb.read_lock(lock)


def test_a_lock_with_a_second_source_archive_is_refused(tmp_path: Path) -> None:
    files = {**LOCK_FILES, "numpy-2.0.tar.gz": b"numpy source"}
    with pytest.raises(ValueError, match="must be a wheel"):
        tb.read_lock(write_lock(tmp_path, files))


def test_every_target_has_a_measured_download_size() -> None:
    assert set(tb.DOWNLOAD_BYTES) == set(tb.TARGETS)
    assert set(tb.INSTALLED_BYTES) <= set(tb.TARGETS)
    for target, size in tb.DOWNLOAD_BYTES.items():
        assert size > (2e9 if target[2] == "cuda" else 1e8), target
        if target in tb.INSTALLED_BYTES:
            assert tb.INSTALLED_BYTES[target] > size, target


# What the user sees before anything is installed: on every path.


def test_cuda_consent_shows_build_size_alternative_and_nvidia_terms() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)))
    text = tb.consent_text("Linux", "x86_64", choice)
    assert "PyTorch build: PyTorch 2.9.1 with CUDA 12.8." in text
    assert f"Size: {tb.size_text('Linux', 'x86_64', 'cuda')}" in text
    assert f"The CPU build instead: {tb.size_text('Linux', 'x86_64', 'cpu')}" in text
    assert tb.NVIDIA_TERMS in text and tb.CUDNN_TERMS in text


def test_cuda_wheelhouse_consent_still_shows_nvidia_terms(tmp_path: Path) -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)), "cuda")
    text = tb.consent_text("Linux", "x86_64", choice, tmp_path)
    assert "nothing is downloaded" in text and "once installed" in text
    assert tb.NVIDIA_TERMS in text and tb.CUDNN_TERMS in text


def test_cpu_consent_names_the_unused_gpu_and_the_cuda_size() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)), "cpu")
    text = tb.consent_text("Linux", "x86_64", choice)
    assert "PyTorch 2.9.1, CPU only" in text
    assert f"The CUDA build instead: {tb.size_text('Linux', 'x86_64', 'cuda')}" in text
    assert tb.NVIDIA_TERMS not in text


# The installer and how it is called.


def test_uv_settings_from_the_environment_are_removed() -> None:
    base = {
        "PATH": "/usr/bin",
        "UV_NO_VERIFY_HASHES": "1",
        "UV_INDEX_URL": "https://mirror.invalid/simple",
        "UV_EXTRA_INDEX_URL": "https://mirror.invalid/extra",
        "UV_CONSTRAINT": "c.txt",
        "UV_INDEX_STRATEGY": "unsafe-best-match",
        "UV_CACHE_DIR": "/cache",
        "HTTPS_PROXY": "http://proxy:3128",
    }
    assert tb.uv_environment(base) == {
        "PATH": "/usr/bin",
        "UV_CACHE_DIR": "/cache",
        "HTTPS_PROXY": "http://proxy:3128",
    }


def test_an_old_uv_is_refused_with_the_minimum(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tb, "uv_version", lambda _uv: (0, 6, 9))
    with pytest.raises(SystemExit, match="needs uv 0.11.2 or newer; this is uv 0.6.9"):
        tb.check_uv("uv")
    monkeypatch.setattr(tb, "uv_version", lambda _uv: (0, 11, 2))
    tb.check_uv("uv")


def test_install_commands_use_only_locked_hashed_files(tmp_path: Path) -> None:
    entries = tb.read_lock(tb.lock_path("Linux", "x86_64", "cuda"), "cuda")
    wheels, source, check = rl.install_commands(
        "uv", Path("/env/bin/python"), entries, None, tmp_path
    )
    for command in (wheels, source):
        assert command[:4] == ["uv", "pip", "install", "--no-config"]
        assert {"--no-index", "--no-deps", "--require-hashes"} <= set(command)
        assert "--torch-backend" not in command and "--offline" not in command
    assert "--no-build-isolation" in source and "--no-build-isolation" not in wheels
    assert check[:4] == ["uv", "pip", "check", "--no-config"]
    written = (tmp_path / "wheels.txt").read_text().splitlines()
    assert len(written) == len(entries) - 1
    assert all(" @ https://" in w and " --hash=sha256:" in w for w in written)
    riboloop = next(e for e in entries if e.name == "riboloop")
    assert (tmp_path / "source.txt").read_text() == (
        f"riboloop @ {RIBOLOOP_URL} --hash=sha256:{riboloop.sha256}\n"
    )


def wheel_bytes(name: str, version: str) -> bytes:
    """A minimal valid wheel with no code."""
    buffer = io.BytesIO()
    dist = f"{name}-{version}.dist-info"
    files = {
        f"{dist}/METADATA": f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n",
        f"{dist}/WHEEL": (
            "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\n"
            "Tag: py3-none-any\n"
        ),
    }
    record = "".join(f"{path},,\n" for path in files) + f"{dist}/RECORD,,\n"
    with zipfile.ZipFile(buffer, "w") as archive:
        for path, text in {**files, f"{dist}/RECORD": record}.items():
            archive.writestr(path, text)
    return buffer.getvalue()


@pytest.mark.skipif(shutil.which("uv") is None, reason="needs uv")
def test_real_uv_installs_a_hashed_file_and_refuses_a_wrong_hash(
    tmp_path: Path,
) -> None:
    uv = shutil.which("uv")
    assert uv is not None
    env = tb.uv_environment({**os.environ, "UV_NO_VERIFY_HASHES": "1"})
    venv = tmp_path / "venv"
    subprocess.run(
        [uv, "venv", "--no-config", "--offline", "--python", sys.executable, str(venv)],
        check=True,
        env=env,
        capture_output=True,
    )
    python = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    wheel = tmp_path / "isd_lock_check-1.0-py3-none-any.whl"
    wheel.write_bytes(wheel_bytes("isd_lock_check", "1.0"))
    good = hashlib.sha256(wheel.read_bytes()).hexdigest()

    def install(sha256: str) -> subprocess.CompletedProcess[str]:
        lock = tmp_path / "lock.txt"
        lock.write_text(f"isd-lock-check @ {wheel.as_uri()} --hash=sha256:{sha256}\n")
        command = [uv, "pip", "install", "--no-config", "--python", str(python)]
        strict = ["--no-index", "--no-deps", "--require-hashes", "--offline"]
        return subprocess.run(
            [*command, *strict, "-r", str(lock)],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    refused = install("0" * 64)
    assert refused.returncode != 0 and "hash" in refused.stderr.lower()
    assert install(good).returncode == 0


# Setup: the commands it runs, the consent step, keeping and switching builds.


class FakeSetup:
    """uv and the provider interpreter, as far as setup uses them."""

    def __init__(self, verify_error: str | None = None) -> None:
        self.calls: list[list[str]] = []
        self.envs: list[dict[str, str]] = []
        self.verify_error = verify_error
        self.verified: list[tb.Gpu | None] = []

    def run(self, argv: list[str], **kwargs: Any) -> Any:
        self.calls.append([str(a) for a in argv])
        self.envs.append(kwargs.get("env") or {})
        if argv[1] == "venv":
            venv = Path(argv[-1])
            python = rl.python_path(venv.parent)
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_text("")
        elif argv[1:3] == ["pip", "install"]:
            venv = Path(argv[argv.index("--python") + 1]).parents[1]
            site = tb.site_packages(venv)
            listed = Path(argv[argv.index("-r") + 1]).read_text()
            for line in listed.splitlines():
                name = line.split(" @ ")[0]
                if name == "torch":
                    filename = line.split(" @ ")[1].split(" ")[0].rsplit("/", 1)[-1]
                    version = filename.split("-")[1].replace("%2B", "+")
                    for old in site.glob("torch-*.dist-info"):
                        old.rmdir()
                    (site / f"torch-{version}.dist-info").mkdir(parents=True)
                if name in ("torch", "transformers", "safetensors", "riboloop"):
                    (site / name).mkdir(parents=True, exist_ok=True)
                    (site / name / "__init__.py").write_text("")
        return SimpleNamespace(returncode=0)

    def verify(self, root: Path, build: str, gpu: tb.Gpu | None) -> dict[str, Any]:
        self.verified.append(gpu)
        if self.verify_error:
            raise RuntimeError(self.verify_error)
        version = tb.installed_version(root / rl.RUNTIME_REVISION)
        return {"torch": version, "cuda": "12.8" if build == "cuda" else None}

    def installs(self) -> list[list[str]]:
        return [c for c in self.calls if c[1:3] == ["pip", "install"]]


@pytest.fixture
def setup(monkeypatch: pytest.MonkeyPatch) -> Callable[..., FakeSetup]:
    def make(
        report: tb.NvidiaReport | None, verify_error: str | None = None
    ) -> FakeSetup:
        fake = FakeSetup(verify_error)
        monkeypatch.setattr(tb, "system", lambda: ("Linux", "x86_64"))
        monkeypatch.setattr(tb, "nvidia_smi", lambda *_: report)
        monkeypatch.setattr(rl, "uv_program", lambda: "uv")
        monkeypatch.setattr("isd_studio.providers.riboloop.subprocess.run", fake.run)
        monkeypatch.setattr(rl, "verify_runtime", fake.verify)
        monkeypatch.setattr("isd_studio.providers.torch_build.os.name", "posix")
        monkeypatch.setenv("UV_INDEX_URL", "https://mirror.invalid/simple")
        monkeypatch.setenv("UV_NO_VERIFY_HASHES", "1")
        return fake

    return make


def answers(*replies: str) -> Callable[[str], str]:
    queue = list(replies)
    return lambda _prompt: queue.pop(0)


def installed(root: Path) -> str | None:
    return tb.installed_version(root / rl.RUNTIME_REVISION)


def test_new_setup_shows_the_cuda_build_and_installs_its_lock(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, ask=answers("y"))
    shown = capsys.readouterr().out
    assert "PyTorch 2.9.1 with CUDA 12.8" in shown and tb.NVIDIA_TERMS in shown
    assert [c[1:3] for c in fake.calls] == [
        ["venv", "--no-config"],
        ["pip", "install"],
        ["pip", "install"],
        ["pip", "check"],
    ]
    for env in fake.envs:
        assert "UV_INDEX_URL" not in env and "UV_NO_VERIFY_HASHES" not in env
    assert installed(tmp_path) == "2.9.1+cu128"
    record = tb.read_record(tmp_path / rl.RUNTIME_REVISION)
    lock = tb.lock_path("Linux", "x86_64", "cuda")
    assert record["build"] == "cuda" and record["lock"] == lock.name
    assert record["lock_sha256"] == tb.file_sha256(lock)
    assert record["gpu"]["bus_id"] == ADA.bus_id
    assert fake.verified == [ADA]  # the check ran on the GPU that passed selection


def test_the_user_can_take_the_cpu_build_instead(
    setup: Callable[..., FakeSetup], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, ask=answers("c"))
    assert installed(tmp_path) == "2.9.1+cpu"
    record = tb.read_record(tmp_path / rl.RUNTIME_REVISION)
    assert record["build"] == "cpu" and record["reason"].startswith("You chose")
    assert "PyTorch 2.9.1, CPU only" in capsys.readouterr().out


def test_declining_downloads_nothing(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(None)
    with pytest.raises(SystemExit, match="nothing was downloaded"):
        rl.ensure_runtime(tmp_path, ask=answers("n"))
    assert fake.calls == []
    assert not (tmp_path / rl.RUNTIME_REVISION).exists()


def test_explicit_cpu_choice_installs_the_cpu_lock(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    assert installed(tmp_path) == "2.9.1+cpu"


def test_explicit_cuda_below_the_driver_minimum_is_kept_only_if_the_gpu_works(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    old = tb.NvidiaReport((gpu("520.61.05"),))
    setup(old, verify_error="it cannot compute on the GPU")
    with pytest.raises(SystemExit, match="Nothing was installed"):
        rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    assert "older than branch 525" in capsys.readouterr().out
    assert not (tmp_path / rl.RUNTIME_REVISION).exists()
    setup(old)
    rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    record = tb.read_record(tmp_path / rl.RUNTIME_REVISION)
    assert record["build"] == "cuda" and "older than branch 525" in record["warning"]


def test_working_environment_is_kept_and_nothing_is_installed(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    setup(None)
    rl.ensure_runtime(tmp_path, ask=answers("y"))
    fake = setup(tb.NvidiaReport((ADA,)))  # a GPU and driver installed later
    rl.ensure_runtime(tmp_path, ask=answers())  # no question
    out = capsys.readouterr().out
    assert "PyTorch 2.9.1+cpu is installed; setup keeps it and installs nothing." in out
    assert "--install-riboloop --torch cuda" in out
    assert fake.calls == []


def test_a_broken_environment_is_set_up_again_with_consent(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    rl.python_path(tmp_path).parent.mkdir(parents=True)
    rl.python_path(tmp_path).write_text("")  # an interpreter, but no packages
    fake = setup(None)
    rl.ensure_runtime(tmp_path, ask=answers("y"))
    assert len(fake.installs()) == 2 and installed(tmp_path) == "2.9.1+cpu"


def test_switching_builds_replaces_the_environment_after_it_works(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    venv = tmp_path / rl.RUNTIME_REVISION
    assert installed(tmp_path) == "2.9.1+cu128"
    assert not venv.with_name(venv.name + ".previous").exists()
    assert [c[1] for c in fake.calls].count("venv") == 2


def test_failed_switch_restores_the_previous_build(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    setup(tb.NvidiaReport((ADA,)), verify_error="it cannot compute on the GPU")
    with pytest.raises(SystemExit) as failed:
        rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    message = str(failed.value)
    assert "Setup of the CUDA build failed: it cannot compute on the GPU" in message
    assert "PyTorch 2.9.1+cpu stays installed" in message
    assert "--install-riboloop --torch cpu" in message
    venv = tmp_path / rl.RUNTIME_REVISION
    assert installed(tmp_path) == "2.9.1+cpu"
    assert not venv.with_name(venv.name + ".previous").exists()


def test_an_environment_in_use_is_reported_not_a_traceback(
    setup: Callable[..., FakeSetup], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    rename = Path.rename

    def busy(self: Path, target: Any) -> Any:
        if self.name == rl.RUNTIME_REVISION:
            raise PermissionError(13, "The process cannot access the file")
        return rename(self, target)

    monkeypatch.setattr(Path, "rename", busy)
    with pytest.raises(SystemExit, match="in use: close Studio and any job"):
        rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    assert installed(tmp_path) == "2.9.1+cpu"


@pytest.mark.parametrize("finished", [False, True])
def test_an_interrupted_switch_is_resolved_on_the_next_run(
    setup: Callable[..., FakeSetup], tmp_path: Path, finished: bool
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    venv = tmp_path / rl.RUNTIME_REVISION
    # Interrupted after the old environment was set aside and the new one was begun.
    venv.rename(venv.with_name(venv.name + ".previous"))
    site = tb.site_packages(venv)
    (site / "torch-2.9.1+cu128.dist-info").mkdir(parents=True)
    for name in ("torch", "transformers", "safetensors", "riboloop"):
        (site / name).mkdir()
        (site / name / "__init__.py").write_text("")
    rl.python_path(tmp_path).parent.mkdir(parents=True)
    rl.python_path(tmp_path).write_text("")
    if finished:
        tb.write_record(venv, {"build": "cuda"})
    rl.ensure_runtime(tmp_path, ask=answers())  # keeps whichever is complete
    assert installed(tmp_path) == ("2.9.1+cu128" if finished else "2.9.1+cpu")
    assert not venv.with_name(venv.name + ".previous").exists()


def test_failed_new_setup_leaves_nothing_behind(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    setup(tb.NvidiaReport((ADA,)), verify_error="no GPU visible")
    with pytest.raises(SystemExit, match="Nothing was installed"):
        rl.ensure_runtime(tmp_path, ask=answers("y"))
    assert not (tmp_path / rl.RUNTIME_REVISION).exists()


def test_the_post_install_check_runs_on_the_selected_gpu_and_times_out_cleanly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[tuple[list[str], dict[str, str]]] = []

    def run(argv: list[str], **kwargs: Any) -> Any:
        seen.append((argv, kwargs["env"]))
        result = {"torch": "2.9.1+cu128", "cuda": "12.8", "cuda_available": True}
        out = json.dumps({**result, "difference": 0.0})
        return SimpleNamespace(returncode=0, stdout=out, stderr="")

    monkeypatch.setattr("isd_studio.providers.riboloop.subprocess.run", run)
    second = tb.Gpu(ADA.name, ADA.driver, "8.9", 1, "00000000:81:00.0")
    rl.verify_runtime(tmp_path, "cuda", second)
    argv, env = seen[0]
    assert argv[-2:] == ["cuda", "1"] and env["CUDA_DEVICE_ORDER"] == "PCI_BUS_ID"

    def slow(*_: Any, **__: Any) -> Any:
        raise subprocess.TimeoutExpired("python", 300)

    monkeypatch.setattr("isd_studio.providers.riboloop.subprocess.run", slow)
    with pytest.raises(RuntimeError, match="did not finish its check within 300 s"):
        rl.verify_runtime(tmp_path, "cuda", second)


# Wheelhouses: prepared from the committed lock, installed strictly from their own lock.

LOCK_FILES = {
    "torch-2.9.1+cpu-cp311-cp311-manylinux_2_28_x86_64.whl": b"torch wheel",
    "transformers-4.57.6-py3-none-any.whl": b"transformers wheel",
    "hatchling-1.33.0-py3-none-any.whl": b"hatchling wheel",
    f"{rl.RUNTIME_REVISION}.tar.gz": b"riboloop source",
}


def write_lock(folder: Path, files: dict[str, bytes], name: str = "lock.txt") -> Path:
    lines = ["# test lock"]
    for filename, data in files.items():
        package = (
            "riboloop"
            if filename.startswith(rl.RUNTIME_REVISION)
            else filename.split("-")[0]
        )
        url = (
            RIBOLOOP_URL
            if package == "riboloop"
            else f"https://files.example/{filename.replace('+', '%2B')}"
        )
        sha256 = hashlib.sha256(data).hexdigest()
        lines.append(f"{package} @ {url} --hash=sha256:{sha256}")
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text("\n".join(lines) + "\n")
    return path


@pytest.fixture
def committed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A small committed lock standing in for the real ones."""
    lock = write_lock(tmp_path / "locks", LOCK_FILES, "linux-x86_64-cpu.txt")
    monkeypatch.setattr(tb, "lock_path", lambda *_: lock)
    return lock


def wheelhouse(tmp_path: Path, lock: Path, **overrides: str) -> Path:
    folder = tmp_path / "wheelhouse"
    folder.mkdir()
    for filename, data in LOCK_FILES.items():
        (folder / filename).write_bytes(data)
    shutil.copyfile(lock, folder / tb.WHEELHOUSE_LOCK)
    manifest = {
        "riboloop_revision": rl.RUNTIME_REVISION,
        "system": "Linux",
        "machine": "x86_64",
        "build": "cpu",
        "lock": tb.WHEELHOUSE_LOCK,
        "lock_sha256": tb.file_sha256(folder / tb.WHEELHOUSE_LOCK),
        **overrides,
    }
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(json.dumps(manifest))
    return folder


def test_wheelhouse_installs_its_own_lock_offline(
    setup: Callable[..., FakeSetup],
    committed: Path,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = setup(None)
    folder = wheelhouse(tmp_path, committed)
    rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))
    assert "--offline" in fake.calls[0]
    for install in fake.installs():
        assert {"--offline", "--no-index", "--no-deps", "--require-hashes"} <= set(
            install
        )
    record = tb.read_record(tmp_path / "data" / rl.RUNTIME_REVISION)
    assert record["source"] == "wheelhouse"
    out = capsys.readouterr().out
    assert (
        "The wheelhouse holds the CPU build." in out and "nothing is downloaded" in out
    )


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ("tamper", "differs from the file its lock records"),
        ("manifest", "differs from the one its manifest records"),
        ("committed", "prepared by another version of Studio"),
        ("revision", "this Studio needs"),
        ("machine", "prepared for Windows"),
        ("missing", "incomplete"),
    ],
)
def test_a_wheelhouse_that_differs_from_its_lock_is_refused(
    setup: Callable[..., FakeSetup],
    committed: Path,
    tmp_path: Path,
    change: str,
    message: str,
) -> None:
    fake = setup(None)
    overrides = {
        "revision": {"riboloop_revision": "0" * 40},
        "machine": {"system": "Windows", "machine": "AMD64"},
        "manifest": {"lock_sha256": "0" * 64},
    }.get(change, {})
    folder = wheelhouse(tmp_path, committed, **overrides)
    if change == "tamper":
        (folder / "transformers-4.57.6-py3-none-any.whl").write_bytes(b"other")
    if change == "missing":
        (folder / "hatchling-1.33.0-py3-none-any.whl").unlink()
    if change == "committed":
        committed.write_text(committed.read_text() + "# another Studio\n")
    with pytest.raises(SystemExit, match=message):
        rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))
    assert fake.calls == []


def test_a_wheelhouse_holding_another_build_is_refused(
    setup: Callable[..., FakeSetup], committed: Path, tmp_path: Path
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    folder = wheelhouse(tmp_path, committed)
    with pytest.raises(SystemExit, match="holds the cpu build, not the cuda build"):
        rl.ensure_runtime(tmp_path / "data", "cuda", folder, ask=answers("y"))


def test_preparing_into_a_folder_that_is_not_empty_is_refused(tmp_path: Path) -> None:
    folder = tmp_path / "w"
    folder.mkdir()
    (folder / "torch-2.9.1+cu128-cp311-cp311-manylinux_2_28_x86_64.whl").write_text("")
    with pytest.raises(SystemExit, match="not an empty folder"):
        rl.prepare_wheelhouse([str(folder), "--torch", "cpu"])


@pytest.mark.parametrize("damaged", [False, True])
def test_wheelhouse_preparation_downloads_the_lock_checks_and_records_it(
    committed: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, damaged: bool
) -> None:
    by_url = {e.url: LOCK_FILES[e.filename] for e in tb.read_lock(committed)}
    downloads: list[str] = []

    def download(url: str, target: Path, attempts: int = 6) -> None:
        downloads.append(url)
        wrong = damaged and "transformers" in url
        target.write_bytes(b"wrong" if wrong else by_url[url])

    monkeypatch.setattr(tb, "system", lambda: ("Linux", "x86_64"))
    monkeypatch.setattr(rl, "download", download)
    monkeypatch.setattr("builtins.input", lambda _: "y")
    folder = tmp_path / "wheelhouse"
    if damaged:
        with pytest.raises(
            SystemExit, match="does not match the hash its lock records"
        ):
            rl.prepare_wheelhouse([str(folder), "--torch", "cpu"])
        transformers = next(u for u in by_url if "transformers" in u)
        assert downloads.count(transformers) == 2
        return
    rl.prepare_wheelhouse([str(folder), "--torch", "cpu"])
    assert sorted(downloads) == sorted(by_url)  # nothing else fetched, nothing built
    manifest = json.loads((folder / tb.WHEELHOUSE_MANIFEST).read_text())
    assert (manifest["system"], manifest["machine"], manifest["build"]) == (
        "Linux",
        "x86_64",
        "cpu",
    )
    assert manifest["lock_sha256"] == tb.file_sha256(committed)
    assert (folder / tb.WHEELHOUSE_LOCK).read_bytes() == committed.read_bytes()
    assert {p.name for p in folder.iterdir()} == {
        *LOCK_FILES,
        tb.WHEELHOUSE_LOCK,
        tb.WHEELHOUSE_MANIFEST,
    }


def test_wheelhouse_for_another_computer_needs_a_named_build(tmp_path: Path) -> None:
    with pytest.raises(SystemExit, match="name the build"):
        rl.prepare_wheelhouse([str(tmp_path / "w"), "--target", "linux-x86_64"])
    with pytest.raises(SystemExit, match="no cuda build for Darwin"):
        rl.prepare_wheelhouse(
            [str(tmp_path / "w"), "--torch", "cuda", "--target", "macos-arm64"]
        )


class Response:
    """A urlopen response that sends ``data`` and then, if ``drop``, breaks off."""

    def __init__(
        self, status: int, data: bytes, length: int | None, drop: bool
    ) -> None:
        self.status = status
        self.headers = {"Content-Length": str(length)} if length is not None else {}
        self.chunks = [data] if drop else [data, b""]

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self, _size: int) -> bytes:
        if not self.chunks:
            raise ConnectionResetError("connection dropped")
        return self.chunks.pop(0)


def fake_server(
    monkeypatch: pytest.MonkeyPatch, replies: list[Any]
) -> list[dict[str, str]]:
    asked: list[dict[str, str]] = []

    def urlopen(request: Any, timeout: float) -> Any:
        asked.append(dict(request.header_items()))
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    monkeypatch.setattr("time.sleep", lambda _s: None)
    return asked


def test_a_download_of_known_length_resumes_after_a_drop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = fake_server(
        monkeypatch,
        [
            Response(200, b"0123", 10, drop=True),
            Response(206, b"456789", 10, drop=False),
        ],
    )
    rl.download("https://x/a.whl", tmp_path / "a.whl")
    assert (tmp_path / "a.whl").read_bytes() == b"0123456789"
    assert asked[1] == {"Range": "bytes=4-"}


def test_a_generated_archive_starts_again_and_a_416_is_not_trusted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "s.tar.gz").write_bytes(b"stale partial file from an earlier run")
    refused = urllib.error.HTTPError(
        "https://x", 416, "Range Not Satisfiable", email.message.Message(), None
    )
    asked = fake_server(
        monkeypatch,
        [
            Response(200, b"half", None, drop=True),
            refused,
            Response(200, b"whole archive", None, drop=False),
        ],
    )
    rl.download("https://x/s.tar.gz", tmp_path / "s.tar.gz")
    assert (tmp_path / "s.tar.gz").read_bytes() == b"whole archive"
    assert all("Range" not in headers for headers in asked)


# Provider status, the device list and provenance.


def status_with(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str | None,
    report: tb.NvidiaReport | None,
    record: dict[str, Any] | None = None,
) -> dict[str, Any]:
    monkeypatch.setattr(tb, "system", lambda: ("Linux", "x86_64"))
    monkeypatch.setattr(tb, "nvidia_report", lambda *_: report)
    monkeypatch.setattr("isd_studio.providers.torch_build.os.name", "posix")
    if version is not None:
        python = rl.python_path(tmp_path)
        python.parent.mkdir(parents=True)
        python.write_text("")
        venv = tmp_path / rl.RUNTIME_REVISION
        (tb.site_packages(venv) / f"torch-{version}.dist-info").mkdir(parents=True)
        if record is not None:
            tb.write_record(venv, record)
    return rl.torch_status(tmp_path)


def test_status_reports_an_unused_gpu_and_the_command_to_switch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status = status_with(
        tmp_path, monkeypatch, "2.9.1+cpu", tb.NvidiaReport((ADA,)), {"reason": "x"}
    )
    assert status["installed"] is True
    assert status["build"] == "cpu" and status["version"] == "2.9.1+cpu"
    assert status["reason"] == "x"
    assert status["recommended_build"] == "cuda"
    assert status["nvidia_gpu"] == {**vars(ADA), "usable": True, "problem": None}
    assert status["gpu_unused"] is True and status["switch_to"] == "cuda"
    assert status["switch_command"].endswith("--install-riboloop --torch cuda")
    assert status["switch_download"] == tb.size_text("Linux", "x86_64", "cuda")


def test_status_of_the_cuda_build_offers_the_cpu_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status = status_with(tmp_path, monkeypatch, "2.9.1+cu128", tb.NvidiaReport((ADA,)))
    assert status["build"] == "cuda" and status["gpu_unused"] is False
    assert status["switch_command"].endswith("--install-riboloop --torch cpu")


def test_status_of_an_environment_from_an_earlier_studio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status = status_with(tmp_path, monkeypatch, "2.9.1+cpu", None)
    assert status["reason"] == tb.EARLIER
    assert status["note"] == tb.NO_NVIDIA
    assert status["nvidia_gpu"] is None and status["switch_command"] is None


def test_status_of_an_earlier_macos_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status_with(tmp_path, monkeypatch, "2.9.1", None)
    monkeypatch.setattr(tb, "system", lambda: ("Darwin", "arm64"))
    status = rl.torch_status(tmp_path)
    assert status["reason"] == tb.EARLIER_MACOS
    assert status["label"] == "PyTorch 2.9.1 for macOS (CPU and Apple GPU)"
    assert status["note"] is None and status["switch_command"] is None


def test_status_before_setup_offers_the_cpu_command_next_to_the_cuda_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status = status_with(tmp_path, monkeypatch, None, tb.NvidiaReport((ADA,)))
    assert status["installed"] is False and status["build"] is None
    assert status["recommended_build"] == "cuda"
    assert status["cpu_setup_command"].endswith("--install-riboloop --torch cpu")


def test_status_says_why_a_present_gpu_cannot_be_used(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = tb.NvidiaReport((gpu("470.256.02"),))
    status = status_with(tmp_path, monkeypatch, "2.9.1+cpu", report)
    assert status["nvidia_gpu"]["usable"] is False
    assert "from driver branch 525" in status["nvidia_gpu"]["problem"]
    assert status["gpu_unused"] is False and status["switch_command"] is None


def test_a_build_switch_invalidates_the_device_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("isd_studio.providers.torch_build.os.name", "posix")
    keys: list[Any] = []

    def probe(python: Path, exists: bool, build: Any) -> Any:
        keys.append(build)
        return (("cpu", "CPU"),)

    monkeypatch.setattr(rl, "_probe_devices", probe)
    venv = rl.data_root() / rl.RUNTIME_REVISION
    site = tb.site_packages(venv)
    (site / "torch-2.9.1+cu128.dist-info").mkdir(parents=True)
    tb.write_record(venv, {"build": "cuda"})
    rl.device_options()
    (site / "torch-2.9.1+cu128.dist-info").rmdir()
    (site / "torch-2.9.1+cpu.dist-info").mkdir()
    os.utime(venv / tb.RECORD, ns=(1, 1))
    rl.device_options()
    assert keys[0] != keys[1]
    assert keys[0][0] == "2.9.1+cu128" and keys[1][0] == "2.9.1+cpu"


def test_results_record_the_device_name_and_pytorch_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.providers import models, resources

    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("isd_studio.providers.torch_build.os.name", "posix")
    monkeypatch.setattr(rl, "runtime_ready", lambda _: True)
    monkeypatch.setattr(resources, "has_files", lambda *_: True)
    monkeypatch.setattr(rl, "device_options", lambda: {"cpu": "CPU", "cuda": ADA.name})
    venv = rl.data_root() / rl.RUNTIME_REVISION
    (tb.site_packages(venv) / "torch-2.9.1+cu128.dist-info").mkdir(parents=True)
    context = SimpleNamespace(run_process=lambda *_, **__: "[]")
    on_gpu = models.run_model("embed", "10M-Alpha", [], "cuda", 12, {}, context)
    assert on_gpu["device"] == "cuda" and on_gpu["device_name"] == ADA.name
    assert on_gpu["torch"] == "2.9.1+cu128"
    on_cpu = models.run_model("embed", "10M-Alpha", [], "cpu", 12, {}, context)
    assert on_cpu["device_name"] == "CPU"


# The command line.


def test_install_passes_the_build_choice_and_wheelhouse(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: list[tuple[Any, ...]] = []
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("builtins.input", lambda _: "y")

    def ensure(root: Path, requested: str, wheel: Path | None) -> None:
        seen.append((requested, wheel))
        raise SystemExit("stop")

    monkeypatch.setattr(rl, "ensure_runtime", ensure)
    folder = tmp_path / "w"
    folder.mkdir()
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(json.dumps({"build": "cpu"}))
    with pytest.raises(SystemExit):
        rl.install(["--torch", "cpu", "--wheelhouse", str(folder)])
    assert seen == [("cpu", folder)]


def test_setup_asks_nothing_when_it_installs_nothing(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    root = rl.data_root()
    setup(None)
    rl.ensure_runtime(root, ask=answers("y"))
    for revision, files in (
        (rl.MODEL_REVISION, rl.MODEL_FILES),
        (rl.HEAD_REVISION, rl.HEAD_FILES),
    ):
        for name in files:
            (root / revision / name).parent.mkdir(parents=True, exist_ok=True)
            (root / revision / name).write_text("")

    def no_question(prompt: str) -> str:
        raise AssertionError(f"asked: {prompt}")

    monkeypatch.setattr("builtins.input", no_question)
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.install([])
    out = capsys.readouterr().out
    assert "setup keeps it and installs nothing" in out
    assert "already set up; nothing was downloaded" in out
    assert "--install-riboloop --torch cuda" in out  # the GPU could be used
    assert fake.calls == []
    # Asking for the other build is an installation: the licence question comes first.
    asked: list[str] = []

    def decline(prompt: str) -> str:
        asked.append(prompt)
        return "n"

    monkeypatch.setattr("builtins.input", decline)
    rl.install(["--torch", "cuda"])
    assert asked == ["Download these separately licensed resources? [y/N] "]


def test_runtime_entry_point_accepts_setup_options(tmp_path: Path) -> None:
    done = subprocess.run(
        [sys.executable, "-m", "isd_studio.runtime", "--install-riboloop", "--help"],
        capture_output=True,
        text=True,
        check=True,
        env={"ISD_STUDIO_DATA_DIR": str(tmp_path), "PATH": ""},
    )
    assert "--torch {auto,cpu,cuda}" in done.stdout and "--wheelhouse" in done.stdout


def offline_check_answers() -> list[str]:
    """The answers packaging/verify_offline.py gives --install-riboloop."""
    packaging = Path(__file__).resolve().parents[1] / "packaging"
    sys.path.insert(0, str(packaging))
    try:
        import verify_offline
    finally:
        sys.path.remove(str(packaging))
    args, answers = verify_offline.SETUP_STEPS[0]
    assert args == ["--install-riboloop"]
    return list(answers)


@pytest.mark.parametrize("gpu", [None, ADA], ids=["no-nvidia-gpu", "nvidia-gpu"])
def test_the_offline_check_answers_every_setup_question(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    gpu: tb.Gpu | None,
) -> None:
    # The manual offline validation writes its answers to setup's standard input and
    # closes it. A question added to setup would read past them (EOFError); a question
    # removed would leave one unread. Either breaks only that manual run, so this
    # check makes ordinary CI see it.
    setup(tb.NvidiaReport((gpu,)) if gpu else None)
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))

    def download(
        root: Path, repo: str, revision: str, destination: Path, files: list[str]
    ) -> None:
        for name in files:
            (destination / name).parent.mkdir(parents=True, exist_ok=True)
            (destination / name).write_text("")

    monkeypatch.setattr(rl, "download_files", download)
    stdin = io.StringIO("".join(f"{answer}\n" for answer in offline_check_answers()))
    monkeypatch.setattr(sys, "stdin", stdin)
    rl.install([])
    assert stdin.read() == "", (
        "setup asked fewer questions than the offline check answers"
    )
    assert installed(rl.data_root()) is not None

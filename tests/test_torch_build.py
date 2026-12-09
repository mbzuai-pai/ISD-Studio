"""Provider setup chooses the PyTorch build for the machine (issue #69, finding D12).

No GPU, network or uv is needed: nvidia-smi, uv and the provider interpreter are
replaced by stand-ins that record what setup would run.
"""

import json
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from isd_studio.providers import riboloop as rl
from isd_studio.providers import torch_build as tb

ADA = tb.Gpu("NVIDIA RTX 5000 Ada Generation", "570.195.03", "8.9")
PASCAL = tb.Gpu("NVIDIA GeForce GTX 1080", "575.64.03", "6.1")


# What nvidia-smi reports, and what is concluded from it.


def test_nvidia_smi_csv_is_parsed() -> None:
    output = (
        "NVIDIA RTX 5000 Ada Generation, 570.195.03, 8.9\n"
        "Tesla K80, 470.256.02, [N/A]\n\n"
    )
    assert tb.parse_nvidia_smi(output) == (
        ADA,
        tb.Gpu("Tesla K80", "470.256.02", None),
    )


def test_missing_nvidia_smi_means_no_nvidia_driver(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("isd_studio.providers.torch_build.shutil.which", lambda _: None)
    assert tb.nvidia_smi() is None


def test_old_driver_without_compute_cap_is_asked_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "isd_studio.providers.torch_build.shutil.which", lambda _: "/usr/bin/nvidia-smi"
    )
    asked: list[str] = []

    def run(argv: list[str], **_: Any) -> Any:
        asked.append(argv[1])
        if "compute_cap" in argv[1]:
            return SimpleNamespace(returncode=2, stdout="", stderr="Field invalid")
        return SimpleNamespace(returncode=0, stdout="Tesla P4, 450.80.02\n", stderr="")

    report = tb.nvidia_smi(run)
    assert report == tb.NvidiaReport((tb.Gpu("Tesla P4", "450.80.02", None),))
    assert asked == [
        "--query-gpu=name,driver_version,compute_cap",
        "--query-gpu=name,driver_version",
    ]


def test_nvidia_smi_that_cannot_reach_the_driver_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "isd_studio.providers.torch_build.shutil.which", lambda _: "/usr/bin/nvidia-smi"
    )
    failed = (
        "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA "
        "driver. Make sure that the latest NVIDIA driver is installed and running.\n"
    )

    def run(*_: Any, **__: Any) -> Any:
        return SimpleNamespace(returncode=9, stdout=failed, stderr="")

    report = tb.nvidia_smi(run)
    assert report is not None and report.gpus == ()
    assert report.error is not None and report.error.startswith("NVIDIA-SMI has failed")


# The choice: GPU and driver present, GPU without a usable driver, no GPU, CPU chosen.


def test_supported_gpu_and_driver_get_the_cuda_build() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)))
    assert choice.build == "cuda"
    assert choice.gpu == ADA and choice.problem is None
    assert "RTX 5000 Ada" in choice.reason and "570.195.03" in choice.reason
    assert tb.backend(choice.build) == "cu128"


@pytest.mark.parametrize(
    ("os_name", "driver", "needed"),
    [("Linux", "550.54.15", "570.124.06"), ("Windows", "566.36", "572.61")],
)
def test_driver_too_old_gets_the_cpu_build_and_names_the_driver_needed(
    os_name: str, driver: str, needed: str
) -> None:
    machine = "AMD64" if os_name == "Windows" else "x86_64"
    gpu = tb.Gpu("NVIDIA RTX A4000", driver, "8.6")
    choice = tb.choose(os_name, machine, tb.NvidiaReport((gpu,)))
    assert choice.build == "cpu" and choice.gpu is None
    assert f"driver {driver}" in choice.reason
    assert f"needs driver {needed} or newer" in choice.reason
    assert choice.problem == choice.reason


def test_driver_exactly_at_the_minimum_is_enough() -> None:
    gpu = tb.Gpu("NVIDIA L4", "570.124.06", "8.9")
    assert tb.choose("Linux", "x86_64", tb.NvidiaReport((gpu,))).build == "cuda"


def test_gpu_whose_driver_does_not_answer_gets_the_cpu_build() -> None:
    report = tb.NvidiaReport((), "NVIDIA-SMI has failed")
    choice = tb.choose("Linux", "x86_64", report)
    assert choice.build == "cpu"
    assert "could not read the NVIDIA driver" in choice.reason
    assert "570.124.06 or newer" in choice.reason


def test_gpu_older_than_the_cuda_build_gets_the_cpu_build() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((PASCAL,)))
    assert choice.build == "cpu"
    assert (
        "compute capability 6.1" in choice.reason and "7.0 and newer" in choice.reason
    )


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
    gpu = tb.Gpu("GPU", "580.65.06", capability)
    choice = tb.choose("Linux", machine, tb.NvidiaReport((gpu,)))
    assert (choice.build == "cuda") is usable


@pytest.mark.parametrize("report", [None, tb.NvidiaReport(())])
def test_no_nvidia_gpu_gets_the_cpu_build_and_says_others_are_unused(
    report: tb.NvidiaReport | None,
) -> None:
    choice = tb.choose("Linux", "x86_64", report)
    assert choice.build == "cpu"
    assert choice.reason == tb.NO_NVIDIA
    assert "AMD or Intel" in choice.reason


def test_the_cpu_build_can_be_chosen_with_a_usable_gpu() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)), "cpu")
    assert choice.build == "cpu"
    assert choice.gpu == ADA  # still known, so the status can say it is unused
    assert choice.reason == f"You chose the CPU build. The {ADA.name} is not used."


def test_a_later_gpu_in_the_list_can_be_the_usable_one() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((PASCAL, ADA)))
    assert choice.build == "cuda" and choice.gpu == ADA


def test_cuda_cannot_be_requested_where_it_cannot_run() -> None:
    with pytest.raises(ValueError, match="cannot install the CUDA build"):
        tb.choose("Linux", "x86_64", None, "cuda")
    with pytest.raises(ValueError, match="needs driver 570.124.06"):
        old = tb.Gpu("NVIDIA A100", "535.183.01", "8.0")
        tb.choose("Linux", "x86_64", tb.NvidiaReport((old,)), "cuda")
    with pytest.raises(ValueError, match="for NVIDIA GPUs on Linux and Windows"):
        tb.choose("Darwin", "arm64", None, "cuda")


def test_macos_keeps_the_standard_build() -> None:
    choice = tb.choose("Darwin", "arm64", None)
    assert choice.build == "cpu" and "Apple GPU (MPS)" in choice.reason
    assert tb.label("Darwin", "cpu") == "PyTorch 2.9.1 for macOS (CPU and Apple GPU)"


def test_systems_without_a_cuda_wheel_get_the_cpu_build() -> None:
    choice = tb.choose("Windows", "ARM64", tb.NvidiaReport((ADA,)))
    assert choice.build == "cpu" and "no CUDA build" in choice.reason


# What the user sees before anything is downloaded.


def test_every_target_has_a_measured_download_size() -> None:
    assert set(tb.DOWNLOAD_BYTES) == set(tb.TARGETS)
    assert set(tb.INSTALLED_BYTES) <= set(tb.TARGETS)
    for target, size in tb.DOWNLOAD_BYTES.items():
        # The CUDA build is gigabytes; a CPU build is hundreds of megabytes.
        assert size > (2e9 if target[2] == "cuda" else 1e8), target
        if target in tb.INSTALLED_BYTES:
            assert tb.INSTALLED_BYTES[target] > size, target  # wheels are compressed
    assert tb.size_text("Linux", "x86_64", "cuda").startswith(
        "about 4.1 GB to download"
    )


def test_cuda_consent_shows_build_size_alternative_and_nvidia_terms() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)))
    text = tb.consent_text("Linux", "x86_64", choice)
    assert "PyTorch build: PyTorch 2.9.1 with CUDA 12.8." in text
    assert f"Size: {tb.size_text('Linux', 'x86_64', 'cuda')}" in text
    assert f"The CPU build instead: {tb.size_text('Linux', 'x86_64', 'cpu')}" in text
    assert tb.NVIDIA_TERMS in text and tb.CUDNN_TERMS in text
    assert "does not include or redistribute" in text


def test_cpu_consent_names_the_unused_gpu_and_the_cuda_size() -> None:
    choice = tb.choose("Linux", "x86_64", tb.NvidiaReport((ADA,)), "cpu")
    text = tb.consent_text("Linux", "x86_64", choice)
    assert "PyTorch 2.9.1, CPU only" in text
    assert f"The CUDA build instead: {tb.size_text('Linux', 'x86_64', 'cuda')}" in text
    assert tb.NVIDIA_TERMS not in text


# Setup: the commands it runs, the consent step, keeping and switching builds.


class FakeSetup:
    """uv and the provider interpreter, as far as setup uses them."""

    def __init__(self, root: Path, verify_error: str | None = None) -> None:
        self.root = root
        self.calls: list[list[str]] = []
        self.verify_error = verify_error

    def run(self, argv: list[str], **_: Any) -> Any:
        self.calls.append([str(a) for a in argv])
        if argv[1] == "venv":
            venv = Path(argv[-1])
            python = rl.python_path(venv.parent)
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_text("")
        elif argv[1:3] == ["pip", "install"]:
            venv = Path(argv[argv.index("--python") + 1]).parents[1]
            if "--torch-backend" in argv:
                backend = argv[argv.index("--torch-backend") + 1]
            else:
                folder = Path(argv[argv.index("--find-links") + 1])
                manifest = json.loads((folder / tb.WHEELHOUSE_MANIFEST).read_text())
                backend = tb.backend(manifest["build"])
            site = tb.site_packages(venv)
            for old in site.glob("torch-*.dist-info"):
                old.rmdir()
            (site / f"torch-2.9.1+{backend}.dist-info").mkdir(parents=True)
        return SimpleNamespace(returncode=0)

    def verify(self, root: Path, build: str) -> dict[str, Any]:
        if self.verify_error:
            raise RuntimeError(self.verify_error)
        version = tb.installed_version(root / rl.RUNTIME_REVISION)
        return {"torch": version, "cuda": "12.8" if build == "cuda" else None}

    def installs(self) -> list[list[str]]:
        return [c for c in self.calls if c[1:3] == ["pip", "install"]]


@pytest.fixture
def setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[..., FakeSetup]:
    def make(
        report: tb.NvidiaReport | None, verify_error: str | None = None
    ) -> FakeSetup:
        fake = FakeSetup(tmp_path, verify_error)
        monkeypatch.setattr(tb, "system", lambda: ("Linux", "x86_64"))
        monkeypatch.setattr(tb, "nvidia_smi", lambda *_: report)
        monkeypatch.setattr(rl, "uv_program", lambda: "uv")
        monkeypatch.setattr("isd_studio.providers.riboloop.subprocess.run", fake.run)
        monkeypatch.setattr(rl, "verify_runtime", fake.verify)
        monkeypatch.setattr("isd_studio.providers.torch_build.os.name", "posix")
        return fake

    return make


def answers(*replies: str) -> Callable[[str], str]:
    queue = list(replies)
    return lambda _prompt: queue.pop(0)


def test_new_setup_shows_the_cuda_build_and_installs_it(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, ask=answers("y"))
    shown = capsys.readouterr().out
    assert "PyTorch 2.9.1 with CUDA 12.8" in shown and tb.NVIDIA_TERMS in shown
    [install] = fake.installs()
    assert install[install.index("--torch-backend") + 1] == "cu128"
    assert "torch==2.9.1" in install and "transformers==4.57.6" in install
    record = tb.read_record(tmp_path / rl.RUNTIME_REVISION)
    assert record["build"] == "cuda" and record["torch"] == "2.9.1+cu128"
    assert record["gpu"]["name"] == ADA.name


def test_the_user_can_take_the_cpu_build_instead(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, ask=answers("c"))
    [install] = fake.installs()
    assert install[install.index("--torch-backend") + 1] == "cpu"
    record = tb.read_record(tmp_path / rl.RUNTIME_REVISION)
    assert record["build"] == "cpu" and record["reason"].startswith("You chose")


def test_declining_downloads_nothing(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(None)
    with pytest.raises(SystemExit, match="nothing was downloaded"):
        rl.ensure_runtime(tmp_path, ask=answers("n"))
    assert fake.calls == []
    assert not (tmp_path / rl.RUNTIME_REVISION).exists()


def test_explicit_cpu_choice_installs_the_cpu_build(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    [install] = fake.installs()
    assert install[install.index("--torch-backend") + 1] == "cpu"


def test_installed_cpu_build_is_kept_when_a_gpu_appears(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    setup(None)
    rl.ensure_runtime(tmp_path, ask=answers("y"))
    fake = setup(tb.NvidiaReport((ADA,)))  # a GPU and driver installed later
    rl.ensure_runtime(tmp_path, ask=answers())  # no question: nothing to fetch
    out = capsys.readouterr().out
    assert "PyTorch 2.9.1+cpu is installed; setup keeps it." in out
    assert "--install-riboloop --torch cuda" in out
    [install] = fake.installs()
    assert install[install.index("--torch-backend") + 1] == "cpu"
    assert not any(c[1] == "venv" for c in fake.calls)


def test_switching_builds_replaces_the_environment_after_it_works(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    rl.ensure_runtime(tmp_path, "cuda", ask=answers("y"))
    venv = tmp_path / rl.RUNTIME_REVISION
    assert tb.installed_version(venv) == "2.9.1+cu128"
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
    assert tb.installed_version(venv) == "2.9.1+cpu"
    assert not venv.with_name(venv.name + ".previous").exists()


@pytest.mark.parametrize("finished", [False, True])
def test_an_interrupted_switch_is_resolved_on_the_next_run(
    setup: Callable[..., FakeSetup], tmp_path: Path, finished: bool
) -> None:
    setup(tb.NvidiaReport((ADA,)))
    rl.ensure_runtime(tmp_path, "cpu", ask=answers("y"))
    venv = tmp_path / rl.RUNTIME_REVISION
    # Interrupted after the old environment was set aside and the new one was begun.
    venv.rename(venv.with_name(venv.name + ".previous"))
    (tb.site_packages(venv) / "torch-2.9.1+cu128.dist-info").mkdir(parents=True)
    rl.python_path(tmp_path).parent.mkdir(parents=True)
    rl.python_path(tmp_path).write_text("")
    if finished:
        tb.write_record(venv, {"build": "cuda"})
    rl.ensure_runtime(tmp_path, ask=answers())  # keeps whichever is complete
    assert tb.installed_version(venv) == ("2.9.1+cu128" if finished else "2.9.1+cpu")
    assert not venv.with_name(venv.name + ".previous").exists()


def test_failed_new_setup_leaves_nothing_behind(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    setup(tb.NvidiaReport((ADA,)), verify_error="no GPU visible")
    with pytest.raises(SystemExit, match="Nothing was installed"):
        rl.ensure_runtime(tmp_path, ask=answers("y"))
    assert not (tmp_path / rl.RUNTIME_REVISION).exists()


def wheelhouse(tmp_path: Path, **overrides: str) -> Path:
    folder = tmp_path / "wheelhouse"
    folder.mkdir()
    manifest = {
        "riboloop_revision": rl.RUNTIME_REVISION,
        "system": "Linux",
        "machine": "x86_64",
        "build": "cpu",
        **overrides,
    }
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(json.dumps(manifest))
    return folder


def test_wheelhouse_installs_without_network(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = setup(None)
    folder = wheelhouse(tmp_path)
    rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))
    venv_call = next(c for c in fake.calls if c[1] == "venv")
    assert "--offline" in venv_call
    [install] = fake.installs()
    assert install[install.index("--find-links") + 1] == str(folder)
    assert {"--offline", "--no-index"} <= set(install)
    assert "--torch-backend" not in install
    assert "riboloop" in install  # the wheel built from the pinned revision
    record = tb.read_record(tmp_path / "data" / rl.RUNTIME_REVISION)
    assert record["source"] == "wheelhouse"
    assert (
        f"From the wheelhouse {folder}; nothing is downloaded."
        in capsys.readouterr().out
    )


def test_damaged_wheelhouse_is_refused_before_anything_changes(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    fake = setup(None)
    folder = wheelhouse(tmp_path)
    (folder / "torch-2.9.1+cpu-cp311-cp311-manylinux_2_28_x86_64.whl").write_bytes(b"x")
    manifest = json.loads((folder / tb.WHEELHOUSE_MANIFEST).read_text())
    manifest["files"] = [
        {"name": "torch-2.9.1+cpu-cp311-cp311-manylinux_2_28_x86_64.whl", "sha256": "0"}
    ]
    (folder / tb.WHEELHOUSE_MANIFEST).write_text(json.dumps(manifest))
    with pytest.raises(SystemExit, match="differs from the file that was downloaded"):
        rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))
    assert fake.calls == []


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"riboloop_revision": "0" * 40}, "this Studio needs"),
        ({"system": "Windows", "machine": "AMD64"}, "prepared for Windows"),
    ],
)
def test_wheelhouse_for_another_studio_or_machine_is_refused(
    setup: Callable[..., FakeSetup],
    tmp_path: Path,
    override: dict[str, str],
    message: str,
) -> None:
    setup(None)
    folder = wheelhouse(tmp_path, **override)
    with pytest.raises(SystemExit, match=message):
        rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))


def test_cuda_wheelhouse_needs_a_usable_gpu(
    setup: Callable[..., FakeSetup], tmp_path: Path
) -> None:
    setup(None)
    folder = wheelhouse(tmp_path, build="cuda")
    with pytest.raises(SystemExit, match="cannot install the CUDA build"):
        rl.ensure_runtime(tmp_path / "data", wheelhouse=folder, ask=answers("y"))


# Provider status, as the desktop shows it.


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
    old = tb.Gpu("NVIDIA A100", "535.183.01", "8.0")
    status = status_with(tmp_path, monkeypatch, "2.9.1+cpu", tb.NvidiaReport((old,)))
    assert status["nvidia_gpu"]["usable"] is False
    assert "needs driver 570.124.06" in status["nvidia_gpu"]["problem"]
    assert status["gpu_unused"] is False and status["switch_command"] is None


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
    with pytest.raises(SystemExit):
        rl.install(["--torch", "cpu", "--wheelhouse", str(tmp_path / "w")])
    assert seen == [("cpu", tmp_path / "w")]


def test_runtime_entry_point_accepts_setup_options(tmp_path: Path) -> None:
    done = subprocess.run(
        [sys.executable, "-m", "isd_studio.runtime", "--install-riboloop", "--help"],
        capture_output=True,
        text=True,
        check=True,
        env={"ISD_STUDIO_DATA_DIR": str(tmp_path), "PATH": ""},
    )
    assert "--torch {auto,cpu,cuda}" in done.stdout and "--wheelhouse" in done.stdout


# Results name the device and PyTorch build that computed them.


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


# Preparing a wheelhouse on a connected computer.


def lock_for(source: Path, wheel: Path, sha256: str) -> str:
    return (
        'lock-version = "1.0"\n'
        "[[packages]]\n"
        'name = "torch"\nversion = "2.9.1"\n'
        f'wheels = [{{ url = "{wheel.as_uri()}", hashes = {{ sha256 = "{sha256}" }} }}]\n'
        "[[packages]]\n"
        'name = "riboloop"\nversion = "0.1.0"\n'
        f'archive = {{ url = "{source.as_uri()}" }}\n'
    )


@pytest.mark.parametrize("damaged", [False, True])
def test_wheelhouse_downloads_checks_and_records_every_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, damaged: bool
) -> None:
    import hashlib

    index = tmp_path / "index"
    index.mkdir()
    wheel = index / "torch-2.9.1-cp311-none-macosx_11_0_arm64.whl"
    wheel.write_bytes(b"torch wheel")
    source = index / "riboloop.tar.gz"
    source.write_bytes(b"riboloop source")
    recorded = hashlib.sha256(b"other" if damaged else b"torch wheel").hexdigest()
    folder = tmp_path / "wheelhouse"
    ran: list[list[str]] = []

    def run(argv: list[str], **_: Any) -> Any:
        ran.append([str(a) for a in argv])
        if argv[1:3] == ["pip", "compile"]:
            lock = Path(argv[argv.index("-o") + 1])
            lock.write_text(lock_for(source, wheel, recorded))
        elif argv[1] == "build":
            out = Path(argv[argv.index("--out-dir") + 1])
            (out / "riboloop-0.1.0-py3-none-any.whl").write_bytes(b"built")
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(tb, "system", lambda: ("Darwin", "arm64"))
    monkeypatch.setattr(rl, "uv_program", lambda: "uv")
    monkeypatch.setattr("isd_studio.providers.riboloop.subprocess.run", run)
    monkeypatch.setattr("builtins.input", lambda _: "y")
    if damaged:
        with pytest.raises(SystemExit, match="does not match the hash"):
            rl.prepare_wheelhouse([str(folder), "--torch", "cpu"])
        assert not (folder / wheel.name).exists()
        return
    rl.prepare_wheelhouse([str(folder), "--torch", "cpu"])
    compile_call = next(c for c in ran if c[1:3] == ["pip", "compile"])
    assert compile_call[compile_call.index("--torch-backend") + 1] == "cpu"
    assert compile_call[compile_call.index("--python-platform") + 1] == (
        "aarch64-apple-darwin"
    )
    manifest = json.loads((folder / tb.WHEELHOUSE_MANIFEST).read_text())
    assert manifest["riboloop_revision"] == rl.RUNTIME_REVISION
    assert (manifest["system"], manifest["machine"], manifest["build"]) == (
        "Darwin",
        "arm64",
        "cpu",
    )
    assert {f["name"] for f in manifest["files"]} == {
        wheel.name,
        "riboloop-0.1.0-py3-none-any.whl",
    }
    assert not list(folder.glob("*.tar.gz"))  # the source was built into a wheel


def test_wheelhouse_for_another_computer_needs_a_named_build(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    with pytest.raises(SystemExit, match="name the build"):
        rl.prepare_wheelhouse([str(tmp_path / "w"), "--target", "linux-x86_64"])
    monkeypatch.setattr("builtins.input", lambda _: "n")
    with pytest.raises(SystemExit, match="no cuda build for Darwin"):
        rl.prepare_wheelhouse(
            [str(tmp_path / "w"), "--torch", "cuda", "--target", "macos-arm64"]
        )

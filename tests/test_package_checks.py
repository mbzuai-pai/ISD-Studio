"""Installed-package checks: native files are matched by content, and a failed launch
of the installed shell leaves no process behind."""

import hashlib
import importlib
import json
import os
import socket
import sys
import time
from pathlib import Path
from typing import Any

import pytest

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def load(name: str) -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module(name)
    finally:
        sys.path.remove(str(PACKAGING))


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def test_native_files_are_matched_by_content(tmp_path: Path) -> None:
    inspect = load("inspect_package")
    plugin, service = b"\x7fELF plugin", b"\x7fELF service"
    inventory = {
        "target": "x86_64-unknown-linux-gnu",
        "bundled_files": {"libgsttauriasset.so": [digest(plugin)]},
    }

    def problem(name: str, data: bytes, target: str | None = None) -> Any:
        path = tmp_path / name
        path.write_bytes(data)
        checked = {**inventory, "target": target or inventory["target"]}
        return inspect.native_code_problem(path, checked, digest(service))

    assert problem("libgsttauriasset.so", plugin) is None
    assert "Tauri bundler" in problem("libgsttauriasset.so", b"\x7fELF other")
    assert problem("isd-runtime", service) is None
    assert "service" in problem("isd-runtime", b"\x7fELF other")
    windows = "x86_64-pc-windows-msvc"
    assert problem("uninstall.exe", b"MZ..NullsoftInst..", windows) is None
    assert "NSIS" in problem("uninstall.exe", b"MZ....", windows)
    assert "not covered" in problem("uninstall.exe", b"MZ..NullsoftInst..")
    assert "not covered" in problem("libextra.so", b"\x7fELF")


@pytest.mark.parametrize(
    ("relative", "problem"),
    [
        ("resources/torch/lib/libtorch_cpu.dylib", "Optional provider content"),
        ("lib/python3.11/nvidia/cudnn/include/cudnn.h", "Optional provider content"),
        ("lib/triton/_c/include.txt", "Optional provider content"),
        ("lib/libcudnn.so.9", "NVIDIA CUDA library"),
        ("bin/cublas64_12.dll", "NVIDIA CUDA library"),
        ("lib/libcudart.so.12.8.90", "NVIDIA CUDA library"),
        ("lib/libnccl.so.2", "NVIDIA CUDA library"),
        ("heads/model.safetensors", "Model weights"),
        ("resources/notices/third-party-notices.txt", None),
        ("isd-runtime", None),
    ],
)
def test_pytorch_and_nvidia_content_is_refused(
    relative: str, problem: str | None
) -> None:
    # Provider setup installs PyTorch and, for the CUDA build, NVIDIA's libraries on
    # the user's computer; Studio's installers must never contain them (#69).
    assert load("inspect_package").excluded(relative) == problem


def unused_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def fake_shell(tmp_path: Path, body: str) -> Path:
    script = tmp_path / "shell.py"
    script.write_text(f"import subprocess, sys, time\n{body}\n")
    shell = tmp_path / "isd-studio"
    shell.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
    shell.chmod(0o755)
    return shell


def gone(pid: int, within: float = 5) -> bool:
    end = time.monotonic() + within
    while time.monotonic() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.05)
    return False


@pytest.mark.skipif(os.name == "nt", reason="the fake shell is a POSIX script")
def test_failed_health_check_stops_the_shell_and_its_service(tmp_path: Path) -> None:
    installed = load("installed_app")
    record = tmp_path / "child.json"
    shell = fake_shell(
        tmp_path,
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"open({str(record)!r}, 'w').write(str(child.pid))\n"
        "sys.stdout.buffer.write(b'\\xff\\xfe not UTF-8\\n')\n"
        f"print('ISD_READY {unused_port()} ' + str(child.pid), flush=True)\n"
        "time.sleep(60)",
    )
    started = time.monotonic()
    with pytest.raises(OSError):
        installed.InstalledApp(shell, dict(os.environ), ready_timeout=30)
    assert time.monotonic() - started < 20
    assert gone(json.loads(record.read_text()))


@pytest.mark.skipif(os.name == "nt", reason="the fake shell is a POSIX script")
def test_shell_that_exits_fails_at_once(tmp_path: Path) -> None:
    installed = load("installed_app")
    shell = fake_shell(tmp_path, "sys.exit(3)")
    started = time.monotonic()
    with pytest.raises(RuntimeError, match="exit code 3"):
        installed.InstalledApp(shell, dict(os.environ), ready_timeout=120)
    assert time.monotonic() - started < 20

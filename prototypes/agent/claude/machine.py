"""What this machine says about its owner, found when asked and never stored.

A recording must not name a program that runs on the recording machine, an app that is
installed there, the login shell, the time zone or the locale: each tells who the person
is or how they work. A test cannot know the real names, so the scrubber and the identity
check ask the machine at the time they run. The functions return fresh values and keep
nothing: no name found here is written into a file, a cache or a module variable.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
from pathlib import Path

# Locales every machine has: the harness sets the first one for the child, so it says
# nothing about the person. Any other locale in a recording is the machine's.
GENERIC_LOCALES = frozenset({"C", "C.UTF-8", "POSIX", "en_US.UTF-8"})


def _basename(command: str) -> str:
    return command.strip().rsplit("/", 1)[-1]


def running_programs() -> set[str]:
    """Names of the programs running now (`ps`), without their folders or arguments."""
    if sys.platform == "win32":
        return set()
    try:
        out = subprocess.run(
            ["ps", "-A", "-o", "comm="],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
            stdin=subprocess.DEVNULL,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return set()
    return {_basename(line) for line in out.splitlines() if line.strip()}


def installed_apps() -> set[str]:
    """Names of the apps installed here: `.app` bundles on macOS, `.desktop` files on Linux."""
    folders = [
        Path("/Applications"),
        Path("/Applications/Utilities"),
        Path("/System/Applications"),
        Path.home() / "Applications",
        Path("/usr/share/applications"),
        Path.home() / ".local" / "share" / "applications",
    ]
    names: set[str] = set()
    for folder in folders:
        try:
            for item in folder.iterdir():
                if item.suffix in {".app", ".desktop"}:
                    names.add(item.stem)
        except OSError:
            continue
    return names


def login_shells() -> set[str]:
    """The names of the login shell: from the environment and from the account."""
    found = {_basename(os.environ.get("SHELL", ""))}
    if sys.platform != "win32":
        import pwd  # not available on Windows

        try:
            found.add(_basename(pwd.getpwuid(os.getuid()).pw_shell))
        except KeyError:
            pass
    return {name for name in found if name}


def time_zone_names() -> set[str]:
    """This machine's zone: its IANA name, its abbreviations and the offset in each form."""
    found: set[str] = {name for name in time.tzname if name}
    zone = os.environ.get("TZ", "").lstrip(":")
    if zone:
        found.add(zone)
    try:
        target = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in target:
            found.add(target.split("zoneinfo/", 1)[1])
    except OSError:
        pass
    offset = -(
        time.altzone if time.daylight and time.localtime().tm_isdst else time.timezone
    )
    if offset:
        sign = "+" if offset > 0 else "-"
        hours, minutes = divmod(abs(offset) // 60, 60)
        found |= {
            f"{sign}{hours:02d}:{minutes:02d}",
            f"{sign}{hours:02d}{minutes:02d}",
            f"UTC{sign}{hours}",
            f"GMT{sign}{hours}",
        }
        if not minutes:
            found.add(f"{sign}{hours:02d}")
    # Zone names that mean UTC are not the machine's.
    return {name for name in found if name not in {"UTC", "GMT", "Z", "Etc/UTC", "UCT"}}


def personal_names() -> set[str]:
    """What names the person: the computer's display name, its local host name and the
    account's full name. On macOS the first two are what a person typed in Settings, and
    are often "<first name>'s MacBook"."""
    found: set[str] = set()
    if sys.platform == "darwin":
        for key in ("ComputerName", "LocalHostName"):
            try:
                out = subprocess.run(
                    ["scutil", "--get", key],
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=10,
                    stdin=subprocess.DEVNULL,
                ).stdout.strip()
            except (OSError, subprocess.TimeoutExpired):
                out = ""
            found.add(out)
    if sys.platform != "win32":
        import pwd  # not available on Windows

        try:
            found.add(pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0].strip())
        except KeyError:
            pass
    return {name for name in found if len(name) >= 3}


def locales() -> set[str]:
    """Locale names this machine or the shell sets, apart from the ones every machine has."""
    found = {
        value
        for name, value in os.environ.items()
        if name in {"LANG", "LANGUAGE"} or name.startswith("LC_")
    }
    found = {part for value in found for part in re.split(r"[:]", value) if part}
    return {name for name in found if name not in GENERIC_LOCALES}

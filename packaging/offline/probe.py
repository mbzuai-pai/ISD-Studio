"""Network controls for the isolation wrappers: one TCP connection to HOST:443.

  probe.py connect [HOST]   positive control, outside the isolation: must connect,
                            which shows the machine can reach the address at all
  probe.py denied [HOST]    negative control under a deny policy (the macOS sandbox,
                            Windows Firewall): must be refused with a permission
                            error, which a timeout or an unreachable network does not
                            give
  probe.py blocked [HOST]   negative control in the Linux namespace: must not
                            connect; the wrapper's packet capture shows the attempt

Exits 0 when the result is the expected one. Uses only the standard library.
"""

import errno
import socket
import sys

# EPERM: macOS sandbox. EACCES: Linux policies. 10013 (WSAEACCES): Windows Firewall.
DENIED = {errno.EPERM, errno.EACCES, 10013}

mode = sys.argv[1]
if mode not in ("connect", "denied", "blocked"):
    sys.exit(f"Unknown mode {mode}")
host = sys.argv[2] if len(sys.argv) > 2 else "1.1.1.1"
with socket.socket() as probe:
    probe.settimeout(5)
    code = probe.connect_ex((host, 443))
outcome = (
    "connected" if code == 0 else f"failed: {errno.errorcode.get(code, '?')} ({code})"
)
expected = {"connect": code == 0, "denied": code in DENIED, "blocked": code != 0}[mode]
print(
    f"Outbound probe ({mode}) to {host}:443: {outcome}: "
    + ("as expected" if expected else "NOT as expected"),
    flush=True,
)
sys.exit(0 if expected else 1)

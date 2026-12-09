"""Negative control for the isolation wrappers: attempt one outbound connection.

Exits 1 if the connection succeeds, which means the isolation is not in effect.
"""

import socket
import sys

address = sys.argv[1] if len(sys.argv) > 1 else "1.1.1.1"
with socket.socket() as probe:
    probe.settimeout(5)
    code = probe.connect_ex((address, 443))
print(
    f"Outbound probe to {address}:443: {'connected' if code == 0 else f'failed ({code})'}"
)
sys.exit(1 if code == 0 else 0)

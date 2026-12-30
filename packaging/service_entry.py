"""Entry point of the frozen Studio service shipped in the desktop packages.

Without a subcommand this is ``python -m isd_studio.runtime``: the desktop's loopback
service and its setup helpers (``--install-riboloop``, ``--model-resources``,
``--atlas-resources``), dispatched by that module. The installed executable also
provides the local interfaces that a wheel installs as console scripts:

  isd-runtime cli ARGS...   the ``isd-studio`` command line
  isd-runtime mcp ARGS...   the ``isd-studio-mcp`` server, when the build includes it

and the process that reads project files for the service, which starts it itself:

  isd-runtime read-files    ``isd_studio.workspace.reading``

The first two connect to a running local service, such as the desktop's when it is started
with ``ISD_STUDIO_PORT`` set, or one started with ``isd-runtime cli serve``. The
service itself expects the desktop shell to send its per-launch secret on stdin.
"""

import runpy
import sys
from importlib import import_module


def main() -> None:
    command, arguments = sys.argv[1:2], sys.argv[2:]
    if command == ["cli"]:
        sys.argv = ["isd-studio", *arguments]
        import_module("isd_studio.cli").main()
    elif command == ["read-files"]:
        import_module("isd_studio.workspace.reading").main()
    elif command == ["mcp"]:
        try:
            server = import_module("isd_studio.mcp")
        except ModuleNotFoundError as exc:
            if exc.name not in ("isd_studio.mcp", "mcp"):
                raise
            raise SystemExit("This build does not include the MCP server.") from exc
        sys.argv = ["isd-studio-mcp", *arguments]
        server.main()
    else:
        runpy.run_module("isd_studio.runtime", run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main()

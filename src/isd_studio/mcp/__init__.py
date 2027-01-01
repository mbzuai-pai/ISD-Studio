"""Permission-scoped MCP server entry point."""

import os


def main() -> None:
    try:
        # A session's token file selects the tools of a session (ADR 0003, section 3);
        # without one the server is version 1's, unchanged.
        if "ISD_STUDIO_SESSION_TOKEN_FILE" in os.environ:
            from .session import main as run
        else:
            from .server import main as run
    except ModuleNotFoundError as exc:
        if exc.name != "mcp":
            raise
        raise SystemExit(
            "Install isd-studio[mcp] to run the Studio MCP server."
        ) from exc
    run()


if __name__ == "__main__":
    main()

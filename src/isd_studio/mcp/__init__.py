"""Permission-scoped MCP server entry point."""


def main() -> None:
    try:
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

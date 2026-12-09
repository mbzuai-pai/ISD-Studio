"""Command-line entry point for local Studio workflows."""


def main() -> None:
    try:
        from .app import app
    except ModuleNotFoundError as exc:
        if exc.name != "typer":
            raise
        raise SystemExit(
            "Install isd-studio[cli] to use the Studio command line."
        ) from exc
    from isd_studio.client import StudioError

    try:
        app()
    except (StudioError, OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc

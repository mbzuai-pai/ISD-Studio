import json
from pathlib import Path
from typing import Annotated, Any, cast

import typer

from isd_studio.client import DEFAULT_URL, StudioClient

app = typer.Typer(
    no_args_is_help=True, help="Run local ISD Studio scientific workflows."
)
ProjectOption = Annotated[int | None, typer.Option("--project", min=1)]
DeviceOption = Annotated[str, typer.Option("--device")]
FileArg = Annotated[Path, typer.Argument(exists=True, dir_okay=False, readable=True)]


def emit(value: object) -> None:
    typer.echo(json.dumps(value, ensure_ascii=False, allow_nan=False))


def client(ctx: typer.Context) -> StudioClient:
    return cast(StudioClient, ctx.obj)


@app.callback()
def configure(
    ctx: typer.Context,
    url: Annotated[str, typer.Option("--url", envvar="ISD_STUDIO_URL")] = DEFAULT_URL,
) -> None:
    ctx.obj = StudioClient(url)


@app.command()
def serve(port: Annotated[int, typer.Option(min=1, max=65535)] = 8765) -> None:
    """Start the shared FastAPI service on the local loopback interface."""
    try:
        import uvicorn

        from isd_studio.providers import riboloop
        from isd_studio.runtime import app as runtime
    except ModuleNotFoundError as exc:
        raise typer.BadParameter(
            "Install isd-studio[runtime,cli] to start the service."
        ) from exc
    try:
        uvicorn.run(runtime, host="127.0.0.1", port=port, timeout_graceful_shutdown=4)
    finally:
        riboloop.stop_predictions()


@app.command()
def operations(ctx: typer.Context) -> None:
    """List registered job operations."""
    emit(client(ctx).operations())


@app.command()
def models(ctx: typer.Context) -> None:
    """Show checkpoint availability, revisions and optional setup commands."""
    emit(client(ctx).models())


@app.command()
def workflows(
    ctx: typer.Context,
    model: Annotated[
        str, typer.Option(help="Checkpoint, e.g. 160M-Beta.")
    ] = "10M-Alpha",
    seed: Annotated[
        int | None, typer.Option(help="Training seed of the heads.")
    ] = None,
) -> None:
    """Show a model's prediction workflows: head, seeds, limits, readiness, precision."""
    emit(client(ctx).workflows(model, seed))


@app.command()
def heads(
    ctx: typer.Context,
    model: Annotated[str | None, typer.Option(help="Only this checkpoint.")] = None,
    task: Annotated[
        str | None, typer.Option(help="Tasks containing this text.")
    ] = None,
    seed: Annotated[int | None, typer.Option(help="Only this training seed.")] = None,
    offset: Annotated[int, typer.Option(min=0)] = 0,
    limit: Annotated[int, typer.Option(min=1, max=1300)] = 50,
) -> None:
    """List released prediction heads with their readiness and declared precision."""
    emit(
        client(ctx).heads(model=model, task=task, seed=seed, offset=offset, limit=limit)
    )


@app.command()
def atlas(ctx: typer.Context) -> None:
    """Show local SAE dictionaries and evidence availability."""
    emit(client(ctx).atlas())


@app.command()
def create_project(ctx: typer.Context, name: str) -> None:
    emit(client(ctx).create_project(name))


@app.command("import-dataset")
def import_dataset(
    ctx: typer.Context,
    project: int,
    path: FileArg,
    id_column: str = "id",
    sequence_column: str = "sequence",
    target_column: str | None = None,
    group_column: str | None = None,
    split_column: str | None = None,
) -> None:
    emit(
        client(ctx).import_dataset(
            project,
            path,
            id_column=id_column,
            sequence_column=sequence_column,
            target_column=target_column,
            group_column=group_column,
            split_column=split_column,
        )
    )


def parameters(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise typer.BadParameter(f"Invalid JSON in {path.name}: {exc}") from exc
    if not isinstance(value, dict):
        raise typer.BadParameter("The parameters file must contain a JSON object.")
    return value


@app.command()
def submit(
    ctx: typer.Context,
    operation: str,
    path: FileArg,
    project: ProjectOption = None,
    device: DeviceOption = "auto",
) -> None:
    """Submit a registered operation and print its durable job ID and state."""
    emit(
        client(ctx).submit(
            operation, parameters(path), project_id=project, device=device
        )
    )


@app.command()
def predict(
    ctx: typer.Context,
    path: FileArg,
    project: ProjectOption = None,
    device: DeviceOption = "auto",
) -> None:
    emit(client(ctx).predict(parameters(path), project_id=project, device=device))


@app.command()
def interpret(
    ctx: typer.Context,
    path: FileArg,
    project: ProjectOption = None,
    device: DeviceOption = "auto",
) -> None:
    emit(client(ctx).interpret(parameters(path), project_id=project, device=device))


@app.command()
def train(
    ctx: typer.Context,
    path: FileArg,
    project: Annotated[int, typer.Option("--project", min=1)],
    device: DeviceOption = "auto",
) -> None:
    emit(client(ctx).train(parameters(path), project_id=project, device=device))


@app.command()
def job(ctx: typer.Context, job_id: int) -> None:
    emit(client(ctx).job(job_id))


@app.command()
def jobs(ctx: typer.Context, project: ProjectOption = None) -> None:
    emit(client(ctx).jobs(project))


@app.command()
def cancel(ctx: typer.Context, job_id: int) -> None:
    emit(client(ctx).cancel(job_id))


@app.command()
def wait(ctx: typer.Context, job_id: int, timeout: float = 600) -> None:
    row = client(ctx).wait(job_id, timeout=timeout)
    emit(row)
    if row["status"] != "succeeded":
        raise typer.Exit(1)


@app.command()
def result(
    ctx: typer.Context,
    job_id: int,
    output: Annotated[Path | None, typer.Option("--output", "-o")] = None,
) -> None:
    """Print or export the JSON result of a completed job."""
    if output is None:
        emit(client(ctx).result(job_id))
    else:
        emit({"path": str(client(ctx).export(job_id, output))})


@app.command()
def probe(ctx: typer.Context, project: int, artifact: int) -> None:
    """Print a saved probe from its owning project."""
    emit(client(ctx).probe(project, artifact))


@app.command("download-report")
def download_report(
    ctx: typer.Context, project: int, artifact: int, destination: Path
) -> None:
    """Download an exported comparison artifact from its owning project."""
    emit({"path": str(client(ctx).download_report(project, artifact, destination))})

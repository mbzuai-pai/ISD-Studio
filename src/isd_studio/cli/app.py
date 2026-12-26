import json
from pathlib import Path
from typing import Annotated, Any, cast

import typer

from isd_studio.client import DEFAULT_URL, StudioClient

app = typer.Typer(
    no_args_is_help=True,
    help="Run local ISD Studio scientific workflows.",
    pretty_exceptions_show_locals=False,  # a local may hold a secret (ADR 0006)
)
ProjectOption = Annotated[int | None, typer.Option("--project", min=1)]
DeviceOption = Annotated[str, typer.Option("--device")]
DatasetOption = Annotated[
    int | None,
    typer.Option(
        "--dataset",
        min=1,
        help="Use the ID and sequence of every record of this imported dataset as "
        "the job's records. Needs --project.",
    ),
]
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
        from isd_studio import runtime, safeguards, service_secret
        from isd_studio.providers import riboloop
    except ModuleNotFoundError as exc:
        raise typer.BadParameter(
            "Install isd-studio[runtime,cli] to start the service."
        ) from exc

    def ready(bound: int) -> None:
        typer.echo(
            f"ISD Studio is serving at http://127.0.0.1:{bound} (press CTRL+C to "
            "stop). Clients you run find its secret; for curl, see "
            "`isd-studio auth-header --help`.",
            err=True,
        )

    safeguards.harden_process()
    try:
        runtime.serve(
            runtime.server(timeout_graceful_shutdown=4),
            port,
            service_secret.new_secret(),
            ready,
            ends_process=True,
        )
    except (service_secret.UnsafeLocation, runtime.StartError) as exc:
        raise SystemExit(str(exc)) from exc
    finally:
        riboloop.stop_predictions()


@app.command("auth-header")
def auth_header(ctx: typer.Context) -> None:
    """Print the Authorization header that the service at --url requires.

    For curl and other programs that call the service's HTTP routes.
    It works only for a service that you started.
    Anyone who can read this output can use the service until it stops,
    so pipe it into the program instead of a command line or a file:
    isd-studio auth-header | curl -H @- http://127.0.0.1:8765/operations
    Only the header line is printed, to standard output.
    """
    studio = client(ctx)
    if studio.host != "127.0.0.1":
        # localhost can resolve to an address the service does not listen on.
        raise typer.BadParameter(
            "Use --url http://127.0.0.1:PORT, the address the service listens on, "
            "so that the program you pass the header to connects there too."
        )
    typer.echo(f"Authorization: {studio.authorization()}")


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


@app.command()
def project(ctx: typer.Context, project: int) -> None:
    """Show a project with its imported datasets and their record counts."""
    emit(client(ctx).project(project))


@app.command()
def records(
    ctx: typer.Context,
    project: int,
    dataset: int,
    offset: Annotated[int, typer.Option(min=0)] = 0,
    limit: Annotated[int | None, typer.Option(min=1)] = None,
) -> None:
    """Print the records of an imported dataset: ID, sequence, target, group, split."""
    emit(client(ctx).records(project, dataset, offset=offset, limit=limit))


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


# Operations whose parameters take a list of records, which --dataset can fill.
RECORD_OPERATIONS = ("models.predict", "models.embed", "models.apply_probe")


def parameters(
    path: Path,
    ctx: typer.Context | None = None,
    project: int | None = None,
    dataset: int | None = None,
    operation: str = "models.predict",
) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise typer.BadParameter(f"Invalid JSON in {path.name}: {exc}") from exc
    if not isinstance(value, dict):
        raise typer.BadParameter("The parameters file must contain a JSON object.")
    if dataset is not None:
        if operation not in RECORD_OPERATIONS:
            raise typer.BadParameter(
                f"--dataset does not apply to {operation}, which takes no list of "
                f"records. It applies to {', '.join(RECORD_OPERATIONS)}."
            )
        if project is None or ctx is None:
            raise typer.BadParameter(
                f"Name the project that holds dataset {dataset} with --project."
            )
        if "records" in value:
            raise typer.BadParameter(
                f"{path.name} already lists records. Remove them to use --dataset."
            )
        rows = client(ctx).records(project, dataset)
        value["records"] = [{"id": r["id"], "sequence": r["sequence"]} for r in rows]
    return value


@app.command()
def submit(
    ctx: typer.Context,
    operation: str,
    path: FileArg,
    project: ProjectOption = None,
    device: DeviceOption = "auto",
    dataset: DatasetOption = None,
) -> None:
    """Submit a registered operation and print its durable job ID and state."""
    params = parameters(path, ctx, project, dataset, operation)
    emit(client(ctx).submit(operation, params, project_id=project, device=device))


@app.command()
def predict(
    ctx: typer.Context,
    path: FileArg,
    project: ProjectOption = None,
    device: DeviceOption = "auto",
    dataset: DatasetOption = None,
) -> None:
    """Submit a prediction; --dataset takes its records from an imported dataset."""
    params = parameters(path, ctx, project, dataset)
    emit(client(ctx).predict(params, project_id=project, device=device))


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

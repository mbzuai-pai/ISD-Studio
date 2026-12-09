"""Download public RiboLoop resources only after a local user opts in."""

import json
import re
import sys
import tempfile
import urllib.request
from pathlib import Path, PurePosixPath
from typing import Any

from isd_studio.messages import setup_message
from isd_studio.providers import riboloop as rl

# Published checkpoint revisions, embedding widths, and trained Alpha depth range.
MODELS = {
    "10M-Alpha": (rl.MODEL_REVISION, 640, 20),
    "100M-Alpha": ("13b57da1fc144cac0a1378e4d09f7d61dd7cfded", 2048, 16),
    "33M-Beta": ("a4e727bff425fd6c2836abd06cbeaf781cf94ee6", 768, None),
    "160M-Beta": ("9fcbc7d73045f4f7045227b245ae198da0da2a30", 1280, None),
}


def model_id(model: str) -> str:
    if model not in MODELS:
        raise ValueError(f"Unknown RiboLoop model: {model}")
    return f"mbzuai-pai-lab/RiboLoop-FM-{model}-Base"


def revision_id(value: str) -> str:
    if re.fullmatch(r"[0-9a-f]{40}", value) is None:
        raise ValueError("Select a full Hugging Face commit ID.")
    return value


def checkpoint_path(root: Path, model: str, revision: str) -> Path:
    model_id(model)
    revision_id(revision)
    if model == "10M-Alpha" and revision == rl.MODEL_REVISION:
        return root / revision
    return root / "models" / model / revision


def active_revision(root: Path, model: str) -> str:
    model_id(model)
    selected = root / "models" / model / "selected-revision"
    return (
        revision_id(selected.read_text().strip())
        if selected.exists()
        else MODELS[model][0]
    )


def has_files(folder: Path, files: tuple[str, ...] | list[str]) -> bool:
    return all((folder / name).is_file() for name in files)


def select_revision(root: Path, model: str, revision: str) -> None:
    if not has_files(checkpoint_path(root, model, revision), rl.MODEL_FILES):
        raise FileNotFoundError(
            "Checkpoint unavailable offline. Run the model download command first."
        )
    directory = root / "models" / model
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False, mode="w") as out:
        out.write(revision + "\n")
    Path(out.name).replace(directory / "selected-revision")


def cached_revisions(root: Path, model: str) -> list[str]:
    model_id(model)
    directory = root / "models" / model
    versions = {MODELS[model][0]}
    if directory.exists():
        versions.update(
            p.name for p in directory.iterdir() if re.fullmatch(r"[0-9a-f]{40}", p.name)
        )
    return sorted(
        rev
        for rev in versions
        if has_files(checkpoint_path(root, model, rev), rl.MODEL_FILES)
    )


def catalog_path(root: Path) -> Path:
    return root / rl.HEAD_REVISION / "manifest.json"


def head_catalog(root: Path) -> list[dict[str, Any]]:
    manifest = catalog_path(root)
    if not manifest.is_file():
        raise FileNotFoundError(
            setup_message(
                "The head catalog is not downloaded.",
                "the command under Download the head catalog on the Predict page",
                [rl.setup_command("--model-resources", "catalog")],
            )
        )
    return list(json.loads(manifest.read_text())["heads"])


def head_task(path: str, model: str) -> str:
    return re.sub(r"/seed-\d+$", "", path.removeprefix(model + "/"))


def head_files(path: str, model: str) -> list[str]:
    parts = PurePosixPath(path).parts
    if not parts or parts[0] != model or ".." in parts or "\\" in path or ":" in path:
        raise ValueError("Invalid catalog head path.")
    base = model + "/" + head_task(path, model)
    return list(
        dict.fromkeys(
            [
                base + "/config.json",
                path + "/config.json",
                path + "/model.safetensors",
                "README.md",
                "LICENSE",
            ]
        )
    )


def card_precision(root: Path, path: str) -> str | None:
    """The backbone precision a downloaded head card declares (``input.precision``).

    None when the card declares none, or when the head is not downloaded yet (its
    listing then says ``ready: false``): the catalog does not carry the precision.
    """
    try:
        card = json.loads(
            (root / rl.HEAD_REVISION / path / "config.json").read_text(encoding="utf-8")
        )
        value = card["input"].get("precision")
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return None
    return value if isinstance(value, str) else None


def model_list(root: Path) -> dict[str, Any]:
    rows = []
    for model, (_, width, max_depth) in MODELS.items():
        rev = active_revision(root, model)
        cached = cached_revisions(root, model)
        rows.append(
            {
                "id": model,
                "source": model_id(model),
                "revision": rev,
                "license": "CC-BY-NC-4.0",
                "ready": rev in cached and rl.runtime_ready(root),
                "cached_revisions": cached,
                "width": width,
                "max_length": 1022,
                "head_depth": 12 if max_depth else None,
                "fixed_depth": None if max_depth else 5,
                "capabilities": ["embed", "predict"],
                "download_command": rl.setup_command(
                    "--model-resources", "download", model, rev
                ),
                "update_command": rl.setup_command(
                    "--model-resources", "update", model
                ),
                "remove_command": rl.setup_command(
                    "--model-resources", "remove", model, rev
                ),
                "select_commands": {
                    r: rl.setup_command("--model-resources", "select", model, r)
                    for r in cached
                },
            }
        )
    installed = catalog_path(root).is_file()
    return {
        "models": rows,
        "catalog": {
            "ready": installed,
            "count": len(head_catalog(root)) if installed else 0,
            "expected_count": 1300,
            "source": rl.HEADS,
            "revision": rl.HEAD_REVISION,
            "license": "CC-BY-NC-4.0",
            "setup_command": rl.setup_command("--model-resources", "catalog"),
        },
    }


def list_heads(
    root: Path,
    model: str | None,
    task: str | None,
    seed: int | None,
    offset: int,
    limit: int,
) -> dict[str, Any]:
    if model is not None:
        model_id(model)
    matches = []
    for row in head_catalog(root):
        name, path = row["model"], row["path"]
        task_name = head_task(path, name)
        if (
            (model and name != model)
            or (task and task.casefold() not in task_name.casefold())
            or (seed is not None and seed != row["seed"])
        ):
            continue
        matches.append((row, task_name))
    output = []
    for row, task_name in matches[offset : offset + limit]:
        name, path = row["model"], row["path"]
        output.append(
            {
                "path": path,
                "model": name,
                "task": task_name,
                "seed": row["seed"],
                "depth": 12 if name.endswith("Alpha") else None,
                "fixed_depth": None if name.endswith("Alpha") else 5,
                "title": row["title"],
                "output": row["output"],
                "revision": rl.HEAD_REVISION,
                "ready": has_files(root / rl.HEAD_REVISION, head_files(path, name)),
                "declared_precision": card_precision(root, path),
                "setup_command": rl.setup_command("--model-resources", "head", path),
            }
        )
    return {"total": len(matches), "offset": offset, "heads": output}


def resource_cli(arguments: list[str]) -> None:
    """Terminal-only management, so HTTP requests cannot remove or download files."""
    import argparse

    parser = argparse.ArgumentParser(prog="isd-runtime --model-resources")
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("list")
    sub.add_parser("catalog")
    sub.add_parser("head").add_argument("path")
    for action in ("download", "update", "select", "remove"):
        cmd = sub.add_parser(action)
        cmd.add_argument("model", choices=list(MODELS))
        if action != "update":
            cmd.add_argument("revision", nargs=None if action == "select" else "?")
    args = parser.parse_args(arguments)
    root = rl.data_root()
    if args.action == "list":
        print(json.dumps(model_list(root), indent=2))
        return
    if args.action == "select":
        select_revision(root, args.model, args.revision)
        return
    if args.action == "remove":
        rev = args.revision or active_revision(root, args.model)
        folder = checkpoint_path(root, args.model, rev)
        if not folder.is_dir():
            raise FileNotFoundError("This revision is not cached.")
        if input(f"Remove cached {args.model} at {rev}? [y/N] ").strip().lower() in {
            "y",
            "yes",
        }:
            with tempfile.TemporaryDirectory(dir=folder.parent) as trash:
                folder.rename(Path(trash) / "checkpoint")
            if active_revision(root, args.model) == rev:
                (root / "models" / args.model / "selected-revision").unlink(
                    missing_ok=True
                )
        return
    print(
        "RiboLoop source: PolyForm Noncommercial 1.0.0 (https://github.com/mbzuai-pai/RiboLoop). "
        "Weights and heads: CC BY-NC 4.0 (https://huggingface.co/mbzuai-pai-lab)."
    )
    if input(
        "Obtain the separately licensed runtime and requested official resources? [y/N] "
    ).strip().lower() not in {"y", "yes"}:
        return
    if not rl.runtime_ready(root):
        rl.ensure_runtime(root)
    if args.action in ("catalog", "head"):
        destination = root / rl.HEAD_REVISION
        if args.action == "catalog" or not catalog_path(root).is_file():
            rl.download_files(
                root,
                rl.HEADS,
                rl.HEAD_REVISION,
                destination,
                ["manifest.json", "README.md", "LICENSE"],
            )
        if args.action == "head":
            found = next(
                (row for row in head_catalog(root) if row["path"] == args.path), None
            )
            if found is None:
                raise ValueError(
                    "Unknown released head. Inspect the head catalog first."
                )
            files = head_files(found["path"], found["model"])
            rl.download_files(root, rl.HEADS, rl.HEAD_REVISION, destination, files)
        return
    source = model_id(args.model)
    if args.action == "update":
        with urllib.request.urlopen(
            f"https://huggingface.co/api/models/{source}", timeout=30
        ) as info:
            rev = revision_id(json.load(info)["sha"])
    else:
        rev = revision_id(args.revision or active_revision(root, args.model))
    folder = checkpoint_path(root, args.model, rev)
    rl.download_files(root, source, rev, folder, list(rl.MODEL_FILES))
    select_revision(root, args.model, rev)


if __name__ == "__main__":
    resource_cli(sys.argv[1:])

"""Opt-in acquisition of the published dictionaries and feature evidence."""

import argparse
import gzip
import json
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from isd_studio.atlas import library
from isd_studio.atlas.release import DICTIONARIES
from isd_studio.providers import resources, riboloop


def _download(relative: str) -> bytes:
    url = f"{library.SOURCE}/{relative}"
    request = Request(url, headers={"Accept-Encoding": "gzip"})
    for attempt in range(3):
        try:
            with urlopen(request, timeout=120) as response:
                data = response.read()
                return (
                    gzip.decompress(data)
                    if response.headers.get("Content-Encoding") == "gzip"
                    else data
                )
        except OSError as exc:
            if (
                isinstance(exc, HTTPError)
                and exc.code not in {408, 429}
                and exc.code < 500
            ):
                raise
            if attempt == 2:
                raise OSError(
                    f"Could not download {url}. Rerun setup to resume, or use --source-directory with an acquired Atlas v2.1 site/data folder."
                ) from exc
            time.sleep(2**attempt)
    raise AssertionError("Unreachable")


def _cache_report(relative: str, source_dir: Path | None) -> None:
    target = library.root() / relative
    if target.is_file():
        return
    if source_dir is None:
        data = _download(relative)
    else:
        data = (source_dir / relative).read_bytes()
    document = json.loads(data)
    if relative == "index.json":
        if document.get("version") != "v2.1" or not document.get("fits"):
            raise ValueError(
                "Expected the published RiboLoop SAE Concept Atlas v2.1 index"
            )
    elif not isinstance(document.get("features"), list):
        raise ValueError(f"Missing feature evidence in {relative}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
        out.write(data)
    os.replace(out.name, target)


def resource_cli(args: list[str]) -> None:
    parser = argparse.ArgumentParser(prog="isd-runtime --atlas-resources")
    parser.add_argument("action", choices=("catalog", "install"))
    parser.add_argument("sae", nargs="?", choices=sorted(DICTIONARIES))
    parser.add_argument(
        "--source-directory",
        type=Path,
        help="Local copy of the Atlas v2.1 site/data directory",
    )
    options = parser.parse_args(args)
    name = options.sae
    if options.action == "install" and not name:
        parser.error("install requires a dictionary ID")
    print(
        "Optional research resources: RiboLoop SAE Concept Atlas v2.1 reports from",
        options.source_directory or library.SOURCE,
    )
    print("Concept definitions and their source terms:", library.CATALOG_SOURCE)
    if name:
        print(
            f"Optional RiboLoop code: PolyForm Noncommercial 1.0.0 — https://github.com/mbzuai-pai/RiboLoop/blob/{riboloop.RUNTIME_REVISION}/LICENSE"
        )
        print(
            "If needed, uv will install the separate local RiboLoop/PyTorch environment."
        )
        print(
            f"Dictionary and compatible backbone: CC BY-NC 4.0. Source: https://huggingface.co/mbzuai-pai-lab/{name}"
        )
        print(
            "Setup also fetches the published dictionary's pinned inference helper for local use."
        )
    print("Local evidence directory:", library.root())
    if input(
        "Acquire these separately licensed resources for permitted use? [y/N] "
    ).strip().lower() not in {"y", "yes"}:
        return
    _cache_report("index.json", options.source_directory)
    concepts = library.concepts()
    print(f"Indexed {len(concepts)} binary concepts from Atlas v2.1")
    if options.action != "install":
        return
    spec = library.dictionary(name)
    provider = riboloop.data_root()
    if not riboloop.runtime_ready(provider):
        riboloop.ensure_runtime(provider)
    riboloop.download_files(
        provider,
        resources.model_id(spec.model),
        spec.backbone_revision,
        library.checkpoint(name),
        list(riboloop.MODEL_FILES),
    )
    riboloop.download_files(
        provider,
        "mbzuai-pai-lab/" + name,
        spec.revision,
        library.weights(name),
        ["config.json", "model.safetensors", "infer_sae.py", "README.md", "LICENSE"],
    )
    # Evidence URLs are constructed from known release identifiers, never arbitrary URLs.
    keys = [c["id"] for c in concepts]
    if any(not k.replace("_", "").isalnum() for k in keys):
        raise ValueError("Unexpected concept ID in the Atlas index")

    def fetch(key: str) -> None:
        _cache_report(f"concepts/{name}/{key}.json", options.source_directory)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(fetch, keys))
    print(f"{name} ready for offline inspection ({len(keys)} concept reports).")

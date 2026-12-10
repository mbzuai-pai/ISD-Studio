"""This Studio bridge runs in the optional external provider's interpreter."""

import json
import sys
from importlib import import_module
from pathlib import Path
from runpy import run_path


def main() -> None:
    operation, *args = sys.argv[1:]
    if operation == "download":
        repo, revision, destination, *files = args
        import_module("huggingface_hub").snapshot_download(
            endpoint="https://huggingface.co",
            repo_id=repo,
            revision=revision,
            local_dir=destination,
            allow_patterns=files,
        )
        return
    if operation != "predict":
        raise ValueError("Expected download or predict")
    model_path, heads_path = map(Path, args)
    # One single-threaded MKL call before any model code (D13); shared by the workers.
    guard = run_path(str(Path(__file__).with_name("mkl_first_call.py")))
    guard["mkl_first_call"](import_module("torch"))
    riboloop = import_module("riboloop")
    model = riboloop.RiboLoopForMaskedLM.from_pretrained(
        model_path, local_files_only=True
    ).eval()
    tokenizer = riboloop.RiboLoopTokenizer.from_pretrained(
        model_path, local_files_only=True
    )
    head = import_module("riboloop.heads").load_head(
        "10M-Alpha",
        "function",
        "ncrna_class",
        seed=44,
        local_dir=heads_path,
        device="cpu",
    )
    embeddings = riboloop.extract_embeddings(
        model, tokenizer, [sys.stdin.read()], device="cpu", k=12
    )
    values = head.predict(embeddings.sequence_embeddings)[0].tolist()
    ranked = sorted(
        zip(head.labels, values, strict=True), key=lambda item: item[1], reverse=True
    )
    print(
        json.dumps(
            [{"label": label, "probability": value} for label, value in ranked],
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()

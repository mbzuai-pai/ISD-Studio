# Local model resources and embeddings

Studio lists four RiboLoop checkpoints without connecting to a model service. Each entry includes its official repository, selected revision, embedding width, native sequence limit and terms. Weights are CC BY-NC 4.0; the separately installed provider code uses PolyForm Noncommercial 1.0.0. Keep both outside Studio's source and installers.

| Model handle | Width | Computational depth |
| --- | ---: | --- |
| 10M-Alpha | 640 | K=4–20 for embeddings; K=12 for released heads |
| 100M-Alpha | 2,048 | K=4–16 for embeddings; K=12 for released heads |
| 33M-Beta | 768 | Fixed T=5 |
| 160M-Beta | 1,280 | Fixed T=5 |

Use the commands returned by the model registry in a terminal (PowerShell on Windows). From a source checkout, the same operations are available through the module below.

```sh
uv run --extra runtime python -m isd_studio.providers.resources list
uv run --extra runtime python -m isd_studio.providers.resources download 10M-Alpha
uv run --extra runtime python -m isd_studio.providers.resources catalog
uv run --extra runtime python -m isd_studio.providers.resources head 10M-Alpha/function/ncrna_class/seed-44
```

`download MODEL [REVISION]` acquires the chosen official checkpoint and its notices after confirmation; the initial default is a pinned commit. `update MODEL` resolves the official repository's current commit, downloads it, then selects it. `select MODEL REVISION` switches to a complete local copy. `remove MODEL [REVISION]` removes only the indicated cached checkpoint after confirmation; removal of the active revision restores the original default selection. The resource location honors `ISD_STUDIO_DATA_DIR` and reuses the M0 installation. Offline inference never downloads files.

The opt-in catalog reads the pinned official head manifest outside the Studio distribution. Query by model, task substring and seed. Search results expose the actual head subfolder, training seed, output type, required Alpha depth and a setup command. Default-seed folders need not have a `seed-N` suffix. The catalog includes 325 heads per checkpoint: 65 tasks × five training seeds × four checkpoints = 1,300 unique head paths. The reproduction archive is separate.

Submit a `models.embed` job with `model`, `records` (each with a unique `id` and `sequence`), an optional Alpha `depth`, and `level` set to `sequence`, `nucleotide` or `both`. Results retain IDs, normalized sequences, device, depth and model revision. Nucleotide rows follow the input from position 1 through length L. Sequence vectors mean-pool those L rows. Whitespace and letter case are normalized; empty records, duplicate IDs, non-ACGU bases and inputs over 1,022 nucleotides are rejected before inference.

For a scientific comparison, install all four models and run `uv run --extra runtime python packaging/check_model_embeddings.py`. It compares batch results with independent single-record upstream forwards for an eight-nucleotide RNA and the 76-nucleotide tRNA example from the RiboLoop head card. Both levels, token alignment and widths are checked on CPU with a float32 maximum absolute tolerance of 2e-4.

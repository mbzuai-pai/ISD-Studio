# Inspect a released RNA feature

Atlas registers all 11 RiboLoop SAE dictionaries. An SAE is specific to its backbone revision, hook site and occurrence. A feature number belongs to one dictionary. The interface lists each source, terms, stage, dimensions and setup command at `GET /atlas`.

## Optional setup

Install uv for provider setup. Run the command shown for the selected SAE in a terminal and review the terms. The installed helper accepts `--atlas-resources catalog` to fetch the concept index, or `--atlas-resources install RiboLoop-SAE-10M16X-Final` to set up the separate RiboLoop environment if needed, then acquire the index, the pinned backbone, dictionary weights and inference helper, and per-concept reports. An acquired local copy of the publisher's `site/data` can supply reports using `--source-directory PATH`. These research resources remain outside the Studio distribution. Interrupted report downloads resume on the next setup; already cached reports are reused. The registry, search and inspection results expose compute readiness separately from evidence coverage. Until all expected reports are cached, a missing feature association is unresolved. Resume setup to retrieve alternate candidates and examples. For development, the same commands follow `python -m isd_studio.runtime`.

The published [concept dataset](https://huggingface.co/datasets/mbzuai-pai-lab/RiboLoop-SAE-Concepts) and [Atlas v2.1 evidence](https://riboloop-sae-atlas.hf.space/) distinguish 72 binary concepts from 11 scalar readouts. Studio's binary library uses the definitions, evaluation units, test-set AUPRC, optional test AUROC and examples attached to the corresponding dictionary and feature. A missing fit has no inferred score. Examples retain their original split, so a retrieved example may come from training, validation or test.

## Positions and numerical meaning

Search `GET /atlas/features?sae=...&q=...` by exact zero-based feature index or concept text. Blank search includes the entire dictionary, showing features with published fits first. Submit `atlas.inspect` through `POST /jobs` with the chosen SAE, feature and sequence. The optional `structure` field accepts a matching dot-bracket annotation, including crossing pairs encoded with different bracket alphabets.

- The activation track is the selected post-TopK feature at each nucleotide of the input, using the released encoder and its configured hook. Positions and annotated pair endpoints are one-based; BOS/EOS never appear as nucleotides.
- The selected attention call and head use zero-based indices. We capture the query/key tensors presented to the model's attention kernel, including any rotary transform, and apply its scaling and mask. The displayed matrix retains nucleotide rows and columns from the full-token softmax; row sums can therefore be below one. Dot-bracket pairs overlay the supplied annotation. Attention alone does not establish a base pair.
- The loop comparison reports the root mean square of each nucleotide's hidden vector after the selected computational stages. Alpha stages 1–12 are recurrent steps at K=12. Beta stages 0 and 6 are the end of the Prelude and final-normalized Coda; stages 1–5 are the successive core passes.

The shared job system supplies device selection, progress, cancellation and stored results. Further interpretability methods can implement the core `interpret` capability and return their own scientific evidence without assuming a TopK dictionary or reusing SAE feature IDs.

For an independent CPU readback on an Alpha dictionary, pass the unrounded job result and its two cached resource directories to `packaging/check_atlas.py` using the external provider interpreter. The check hooks the backbone's query/key projections and recurrent block outputs, compares the released encoder track, reconstructs the selected attention slice and checks the stage values and one-based nucleotide coordinates.

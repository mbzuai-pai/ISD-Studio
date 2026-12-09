# Troubleshooting

Find the message you see in the left column. Messages from the example script start with `The example did not finish:`. The full technical details of a failed job are in `service.log` in the results folder.

## Setup and running the examples

| Message or symptom | What it means and what to do |
| --- | --- |
| `the local Studio service did not start` | Studio's Python environment is missing or incomplete. Run `uv sync --locked --extra runtime` from the `ISD-Studio` folder, then run the example again with `uv run --no-sync`. |
| `... resources unavailable offline. Run the setup command shown for this workflow.` or `10M-Alpha (f45fbee7) is unavailable offline` | The RiboLoop provider is not set up in the data folder that Studio is using. Run step 4 of [Install](install.md). If you set `ISD_STUDIO_DATA_DIR` during setup, set the same value in this terminal too. |
| `Install the selected dictionary and its pinned backbone using Atlas setup.` | The SAE for the Interpret tutorial is not set up. Run step 5 of [Install](install.md). |
| `Evidence reports cached:` shows fewer than 72 | The Atlas setup was interrupted. Run the step 5 command again; it resumes. |
| `... already exists. Choose a new --out folder.` | The example never overwrites earlier results. Choose another folder or leave out `--out` to get a new time-stamped one. |
| A setup command stops before its final `ready` line | Usually a network interruption. Run the same command again; completed downloads are kept. |
| The setup prompt `[y/N]` does nothing | Type `y` and press Enter. Pressing Enter alone means no, and the command exits without downloading. |

## Results that differ from the expected output

The comparison table at the end of each run lists every check as `pass`, `FAIL`, `note` or `skipped`.

- **`note device`**: you ran on a different device than the reference (for example `--device mps`). This is allowed, but numbers can differ. Use the default CPU to reproduce the reference.
- **`FAIL` on provenance, labels, IDs or split**: the run used a different model revision, input or setting from the reference. Check that you have not edited the example files and that `git status` shows no changes in `examples/`.
- **`FAIL` on numbers, with a small difference**: your hardware or software computed slightly different values. The Interpret example is the most sensitive because its backbone runs in bfloat16. Please report the comparison during the [beta](beta.md), with the `comparison.json` and `run.json` files from the results folder.
- **`skipped`**: you used `--test-double`, which does not run the real model, so model-dependent numbers are not compared.

## Input errors

| Message | What to do |
| --- | --- |
| `Enter one RNA sequence using A, C, G and U.` | The sequence contains another letter, such as T, N or a gap symbol. Convert DNA to RNA (T to U) and remove ambiguous bases. Lower-case letters, spaces and line breaks are accepted. |
| `Enter a sequence between 1 and 1,022 nucleotides.` | RiboLoop's context length is 1,022 nucleotides. Split longer RNAs into windows. Some heads accept less: secondary structure up to 499 nucleotides, PUM2 binding exactly 100. |

## Reporting a problem

Open an issue at [github.com/mbzuai-pai/ISD-Studio/issues](https://github.com/mbzuai-pai/ISD-Studio/issues). Include the Studio commit (`git rev-parse HEAD`), your operating system and processor, the exact command, the full message, and the smallest example that reproduces the problem. Leave out unpublished sequences, credentials and personal file paths. Report security vulnerabilities privately as described in [SECURITY.md](https://github.com/mbzuai-pai/ISD-Studio/blob/main/SECURITY.md).

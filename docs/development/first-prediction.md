# First local RNA prediction

Install the Studio desktop package for your platform and [uv](https://docs.astral.sh/uv/getting-started/installation/). In the prediction workspace, copy the RiboLoop setup command into a terminal. The command identifies the installed Studio helper. Review the displayed terms and enter `y` to download the optional provider. A checkout of Studio and a system installation of Python are unnecessary. For a development checkout, use `uv run --extra runtime python -m isd_studio.runtime --install-riboloop`.

The helper installs the [RiboLoop runtime](https://github.com/mbzuai-pai/RiboLoop/blob/bd1ad93d4de5a097b64aa46cebdc2d6a2283153c/LICENSE) in a separate Python 3.11 environment. Its license is PolyForm Noncommercial 1.0.0. The [10M Alpha checkpoint](https://huggingface.co/mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base/tree/f45fbee7d60a139f7f0a608054e63feb89fb1727) and [classification head](https://huggingface.co/mbzuai-pai-lab/RiboLoop-Heads/tree/f3be8025793b921be24a522f036cdd4b0e88faf9/10M-Alpha/function/ncrna_class/seed-44) are CC BY-NC 4.0. Setup retains the upstream runtime notices and downloads both model cards, licenses and the checkpoint's third-party notices. It reads tokenizer and model classes from the separately installed GitHub runtime.

After setup, check provider availability again. Enter a single RNA sequence using A, C, G and U, or load the [upstream tRNA example](https://huggingface.co/mbzuai-pai-lab/RiboLoop-Heads/blob/f3be8025793b921be24a522f036cdd4b0e88faf9/README.md). Studio removes whitespace, converts letters to uppercase and accepts 1–1,022 nucleotides. Run the prediction and export the result as JSON. Inference uses local files on the CPU, the frozen 10M Alpha checkpoint at depth 12 and the seed-44 RNA-Scope ncRNA classification head. The 13 scores are softmax predictions of the trained head.

## Reproduce the scientific comparison

Use this exact input from the upstream example:

```text
GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA
```

The setup command prints the resource directory. Its default parent is `~/Library/Application Support/ISD Studio` on macOS, `%LOCALAPPDATA%\ISD Studio` on Windows and `$XDG_DATA_HOME/isd-studio` (default `~/.local/share/isd-studio`) on Linux. Studio appends `providers/riboloop` to that location. To stage resources elsewhere, set `ISD_STUDIO_DATA_DIR` consistently for setup and the app.

From a Studio checkout, compare the exported file using the provider's Python. On Windows use `Scripts/python.exe` in place of `bin/python`.

```sh
"$resources/bd1ad93d4de5a097b64aa46cebdc2d6a2283153c/bin/python" \
  packaging/check_riboloop_reference.py prediction.json "$resources"
```

The comparison checks the normalized sequence, nucleotide-to-token mapping, resource revisions and all 13 labeled probabilities (absolute tolerance `1e-6`). It calls the upstream backbone at depth 12, pools the nucleotide states, and applies the upstream head's logits and softmax directly.

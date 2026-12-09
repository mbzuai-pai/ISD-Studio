# Install ISD Studio

This page sets up ISD Studio from its source code and downloads the RiboLoop model files that the three tutorials use. Everything runs on your own computer. No account or GPU is needed.

!!! note "Pre-release"
    ISD Studio is at version 0.5, before its first public release. Desktop installers are not published yet, so this guide installs Studio from source with a few terminal commands. The commands were run on macOS 15 on Apple Silicon. They are written to work on Linux and Windows too, but those systems have not yet been tested with this guide.

## What you will install

| Part | What it is for | Licence | Download | Disk space |
| --- | --- | --- | --- | --- |
| ISD Studio | The local service that stores projects and runs jobs, and the example projects. | Apache-2.0 | under a minute | about 110 MB with its Python environment |
| RiboLoop provider | The separate Python environment, including PyTorch, that runs RiboLoop; the 10M-Alpha checkpoint; the ncRNA classification head. Needed for all three tutorials. | Code: PolyForm Noncommercial 1.0.0. Checkpoint and head: CC BY-NC 4.0. | about 1–2 minutes | about 550 MB |
| One SAE dictionary | Sparse autoencoder `RiboLoop-SAE-10M16X-Final`, its compatible 10M-Alpha checkpoint and the published concept reports. Needed for the Interpret tutorial only. | CC BY-NC 4.0 | about 5 minutes | about 140 MB |

Download times were measured on a fast office connection, where the three downloads add up to about 7 minutes. Allow about 10 minutes for the whole installation on a similar connection, and longer on a slower one.

RiboLoop is optional and obtained separately from its publisher. Studio's own code is Apache-2.0 and its documentation CC BY 4.0. The RiboLoop runtime code is PolyForm Noncommercial 1.0.0 and its checkpoints, heads and SAE weights are CC BY-NC 4.0: use under those grants is limited to noncommercial purposes. Each setup command shows the licences and asks for your consent before downloading anything. See [Licences](licensing.md) for details.

## Before you start

You need:

- a terminal: Terminal on macOS, a shell on Linux, or PowerShell on Windows;
- [git](https://git-scm.com/downloads), to download the source code;
- [uv](https://docs.astral.sh/uv/getting-started/installation/), which installs Python and Studio's dependencies for you. You do not need to install Python yourself;
- an internet connection for setup, and about 1 GB of free disk space.

Check that git and uv work by running `git --version` and `uv --version`. Each should print a version number.

## 1. Download ISD Studio

This copies the source code into a new folder named `ISD-Studio` and moves into it.

```sh
git clone https://github.com/mbzuai-pai/ISD-Studio.git
cd ISD-Studio
```

Run every later command from this folder.

## 2. Create Studio's Python environment

This creates a private Python environment in the `.venv` folder, with exactly the dependency versions Studio was tested with. uv downloads a suitable Python version if your computer lacks one.

```sh
uv sync --locked --extra runtime
```

**Optional check (macOS and Linux).** Run the Predict example against Studio's built-in stand-in for the model, which downloads nothing:

```sh
uv run --no-sync python examples/run_project.py predict --test-double
```

It should end with `Result: the predict example matches the expected output.` This confirms that Studio's service starts, imports data and runs jobs. The numbers it produces are meaningless; the real model comes next.

## 3. Choose where Studio keeps its data

Studio stores projects, job results and downloaded model files in one data folder:

| System | Default data folder |
| --- | --- |
| macOS | `~/Library/Application Support/ISD Studio` |
| Linux | `~/.local/share/isd-studio` (or `$XDG_DATA_HOME/isd-studio`) |
| Windows | `%LOCALAPPDATA%\ISD Studio` |

The default is fine for most people: skip to step 4. To use another folder, for example on a larger disk, set `ISD_STUDIO_DATA_DIR` in the terminal before continuing. It applies to every command you run in that terminal window afterwards, so set it again whenever you open a new terminal.

=== "macOS and Linux"

    ```sh
    export ISD_STUDIO_DATA_DIR="$HOME/isd-studio-data"
    ```

=== "Windows PowerShell"

    ```powershell
    $env:ISD_STUDIO_DATA_DIR = "$HOME\isd-studio-data"
    ```

## 4. Set up the RiboLoop provider

This creates RiboLoop's separate Python environment and downloads the 10M-Alpha checkpoint and the ncRNA classification head that the tutorials use.

```sh
uv run --no-sync python -m isd_studio.runtime --install-riboloop
```

The command first prints the licences and sources of what it will download, then asks:

```text
Download these separately licensed resources? [y/N]
```

Type `y` and press Enter to continue, or press Enter alone to cancel. When it finishes, the last line reads:

```text
RiboLoop is ready for offline prediction. Resources: <your data folder>/providers/riboloop
```

## 5. Set up the SAE dictionary (Interpret tutorial)

This downloads one sparse autoencoder, the checkpoint revision it was trained on and its 72 published concept reports. Skip it if you only want the Predict and Train tutorials.

```sh
uv run --no-sync python -m isd_studio.runtime --atlas-resources install RiboLoop-SAE-10M16X-Final
```

Answer `y` at the prompt. The last line reads:

```text
RiboLoop-SAE-10M16X-Final ready for offline inspection (72 concept reports).
```

If the download is interrupted, run the same command again. It keeps what it already has and fetches the rest.

## 6. Check the installation

Run the Predict example with the real model:

```sh
uv run --no-sync python examples/run_project.py predict
```

It takes about 15 seconds and should end with `Result: the predict example matches the expected output.` You are ready for the [Predict](tutorials/predict.md), [Interpret](tutorials/interpret.md) and [Train](tutorials/train.md) tutorials.

## Working offline

Studio is designed to need no internet connection after setup: it tells the RiboLoop code to use only the downloaded files, and every result records the exact revisions it used.

We checked this on macOS 15 by running all three examples inside a macOS sandbox profile that blocked every outgoing network connection for Studio and the programs it starts, apart from connections to Studio's own local service. All three matched their expected output. Offline use has not been checked on Linux or Windows. If you try it, please report what you see during the [beta](beta.md).

## Other models and heads

The tutorials use the smallest backbone. Studio's registry lists four RiboLoop checkpoints and all 1,300 released prediction heads, each downloaded on request with its own setup command. See [model resources](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/model-resources.md) and [prediction workflows](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/prediction-workflows.md). Larger checkpoints need more disk space and memory.

## Update or remove Studio

- To update, run `git pull` in the `ISD-Studio` folder, then repeat step 2 with the same options you installed with. If you added the command line and MCP server from [Scripts and AI agents](interfaces.md), that is `uv sync --locked --extra runtime --extra cli --extra mcp`.
- To remove Studio, delete the `ISD-Studio` folder.
- To remove everything Studio downloaded or produced, including your projects and results, delete the data folder from step 3.
- The example runs write to the `runs` folder inside `ISD-Studio`. You can delete it at any time.

## Desktop app

The desktop app will arrive with the version 1.0 installers. Until then, use Studio from the command line, from Python, through its REST API or from an AI agent, as described in [Scripts and AI agents](interfaces.md). The desktop app will use the same local service and the same default data folder, so resources you set up here will also be available to it.

If something goes wrong, see [Troubleshooting](troubleshooting.md).

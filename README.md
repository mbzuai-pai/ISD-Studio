# ISD Studio

ISD Studio is a local workspace for scientific AI that you can inspect. It runs foundation models on your own computer to **predict** properties of biological sequences, **interpret** what the model has learned, and **train** small predictors on your own labelled data with held-out evaluation. Every result records the model revision, settings and data it came from. Studio runs as a local service that you use from the command line, from Python, through its REST API or from an AI agent, and it has a desktop app.

The first supported models are [RiboLoop](https://github.com/mbzuai-pai/RiboLoop) RNA foundation models, an optional provider obtained separately under noncommercial licences.

> **Status: version 1.0.0 is released.** Its desktop installers, for macOS on Apple silicon, Windows and Linux, are on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases). They are not code-signed; [Install](docs/user/install.md#desktop-app) explains how to check and open them. [CHANGELOG.md](CHANGELOG.md) lists what 1.0.0 includes and its known limits. Development continues on `main`; track it in [issues](https://github.com/mbzuai-pai/ISD-Studio/issues) and [milestones](https://github.com/mbzuai-pai/ISD-Studio/milestones).

## Try it

You need [git](https://git-scm.com/downloads) and [uv](https://docs.astral.sh/uv/getting-started/installation/). Each RiboLoop setup command shows its licences and asks before downloading (about 700 MB in total on a Mac). On Linux and Windows, setup installs the CUDA build of PyTorch when it finds a supported NVIDIA GPU, which adds about 2.8 GB (Windows) to 3.9 GB (Linux) to the download, and shows that choice and its size first; add `--torch cpu` to `--install-riboloop` for the CPU build.

```sh
git clone https://github.com/mbzuai-pai/ISD-Studio.git
cd ISD-Studio
uv sync --locked --extra runtime
uv run --no-sync python -m isd_studio.runtime --install-riboloop
uv run --no-sync python -m isd_studio.runtime --atlas-resources install RiboLoop-SAE-10M16X-Final
uv run --no-sync python examples/run_project.py predict
```

The last command classifies seven RNAs of known class and checks the result against a stored reference.

## Documentation

- [User guide](docs/user/index.md): [installation](docs/user/install.md), and tutorials for [Predict](docs/user/tutorials/predict.md), [Interpret](docs/user/tutorials/interpret.md) and [Train](docs/user/tutorials/train.md) that explain what the results mean and what they do not show.
- [Example projects](examples/README.md): three projects that run with one command each and compare their output with expected results.
- [The desktop app](docs/user/desktop/index.md): the same workflows in a window, page by page.
- [Scripts and AI agents](docs/user/interfaces.md): the Python library, command line, REST API and MCP server for agents.
- [What Studio checks, and what it cannot promise](docs/user/checks.md): how the results were validated and their known limits.
- [Testing guide](docs/user/beta.md): how to test version 1.0.0 and send a structured report.
- [Development documentation](docs/development/v1.0-plan.md): the v1.0 plan, architecture and validation notes. To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).
- [Plan for v2.0](docs/development/v2.0-plan.md): the proposed agent-native workspace that follows v1.0.

## License

Original Studio code is available under [Apache-2.0](LICENSE). Original documentation and README prose are available under [CC BY 4.0](LICENSE-DOCS). RiboLoop is an optional, separately obtained provider with its own code, model and data terms. The stored reference outputs of the example projects are computed with the RiboLoop checkpoints and follow their CC BY-NC 4.0 terms. See the [licensing and distribution decision](docs/development/licensing.md).

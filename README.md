# ISD Studio

ISD Studio is a local-first workspace for interpretable AI and scientific discovery. Its first release targets RNA prediction, interpretation and probe training with RiboLoop.

The repository currently contains an installable Python package in `src/isd_studio` and the Tauri desktop shell with its React/TypeScript frontend in `apps/desktop`. The shell starts a bundled local Python service. See [desktop packaging](docs/development/desktop-packaging.md) for native builds. Scientific workflows are tracked in the [development plan](docs/development/v1.0-plan.md).

The first desktop workflow classifies one RNA sequence with the optional RiboLoop Alpha 10M model and exports its ranked probabilities. [Run your first prediction](docs/development/first-prediction.md).

The M1 runtime supports [local projects and dataset import](docs/development/workspace.md), [model resources, heads and embeddings](docs/development/model-resources.md), and [persistent CPU or accelerator jobs](docs/development/jobs.md).

For contributor setup and local checks, see [Contributing](CONTRIBUTING.md). Follow development on the [project board](https://github.com/orgs/mbzuai-pai/projects/2).

## License

Original Studio code is available under [Apache-2.0](LICENSE). Original documentation and README prose are available under [CC BY 4.0](LICENSE-DOCS). RiboLoop is an optional, separately obtained provider with its own code, model and data terms. See the [licensing and distribution decision](docs/development/licensing.md).

# ISD Studio

ISD Studio is a local workspace for scientific AI that you can inspect. It runs RNA foundation models on your own computer to predict properties of RNA sequences, to look inside the model at what it has learned, and to train and test small predictors on your own labelled data. Every result records the exact model version, settings and data it came from.

Its first supported model family is [RiboLoop](https://github.com/mbzuai-pai/RiboLoop), a set of RNA foundation models with 1,300 released prediction heads and 11 sparse autoencoders. RiboLoop is optional and obtained separately under its own noncommercial licences; see [Licences](licensing.md).

!!! warning "Pre-release software"
    This guide describes the development version of ISD Studio on the `main` branch; version 1.0.0 is not released yet. Features, names and numbers can still change. A release candidate for 1.0.0, when there is one, is on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases) as a pre-release, with desktop installers; [Install](install.md) also sets Studio up from source.

## What you can do

| Workflow | The question it answers | Tutorial |
| --- | --- | --- |
| **Predict** | Which class, structure or binding property does a released model predict for my RNA, and how strongly? | [Classify RNAs of known class](tutorials/predict.md) |
| **Interpret** | Where in my RNA does a learned feature of the model switch on, and what published evidence is attached to that feature? | [Where does a learned feature fire?](tutorials/interpret.md) |
| **Train** | Can a small model trained on the model's embeddings predict my own measurements on data it has never seen? | [Fit and reuse a probe on held-out data](tutorials/train.md) |

Each tutorial is built around an example project in the repository's [`examples`](https://github.com/mbzuai-pai/ISD-Studio/tree/main/examples) folder. One command runs the project, saves every result and checks it against a stored reference with a stated tolerance. The tutorials explain what the numbers mean scientifically, what you can conclude from them and what you cannot. The [desktop app](desktop/index.md) runs the same three workflows in a window.

## How to read this guide

1. [Install](install.md) Studio and the model files. This takes about 10 minutes on a fast connection, longer on a slower one.
2. Work through the three tutorials in order. Each takes a few minutes.
3. To work in a window instead of a terminal, see [The desktop app](desktop/index.md). To drive Studio from Python, the command line or an AI agent, see [Scripts and AI agents](interfaces.md).
4. Before you report a result, read [What Studio checks, and what it cannot promise](checks.md).
5. Use the [glossary](glossary.md) when a term is new to you.

If something fails, see [Troubleshooting](troubleshooting.md). If you are testing a pre-release, see the [beta testing guide](beta.md).

## Who builds it

ISD Studio is developed in the open at [mbzuai-pai/ISD-Studio](https://github.com/mbzuai-pai/ISD-Studio). Progress is tracked in [issues](https://github.com/mbzuai-pai/ISD-Studio/issues) and [milestones](https://github.com/mbzuai-pai/ISD-Studio/milestones).

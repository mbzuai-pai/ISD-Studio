# The desktop app

The desktop app runs the same scientific workflows as the [tutorials](../tutorials/predict.md), in a window instead of a terminal. This part describes it as it is on the `main` branch; [Get the app](#get-the-app) says how to install it. It starts Studio's local service itself when it opens and stops it when it closes, so you do not need `isd-studio serve`. It keeps projects, datasets, jobs and results in the same data folder as the command line (see step 3 of [Install](../install.md)).

This part of the guide walks through the app page by page:

| Page | What it covers |
| --- | --- |
| [Projects, data and jobs](projects.md) | Create a project, import a dataset, choose the dataset in use, follow and cancel jobs. |
| [Predict](predict.md) | Run a released head over a dataset, and classify one sequence. The story of the [Predict tutorial](../tutorials/predict.md). |
| [Train and compare](train.md) | Train a probe, read its held-out metrics, compare two heads. The story of the [Train tutorial](../tutorials/train.md). |
| [Atlas](atlas.md) | Inspect where a learned feature fires, beside attention and published evidence. The story of the [Interpret tutorial](../tutorials/interpret.md). |

!!! note "The screenshots show demonstration data"
    The screenshots in this part come from the app's development preview, which runs on a made-up demonstration workspace instead of the model. Its projects, file names, sequences, records, numbers, file paths, devices (such as `cuda:0`), error messages and Atlas evidence are invented to show the layout. They are not results of RiboLoop or of any experiment, and they do not match the tutorials. A real installation uses an NVIDIA GPU on Linux and Windows only once setup has installed PyTorch's CUDA build, which it offers when it finds a supported GPU; see [PyTorch builds](../install.md#pytorch-builds). The tutorials give the real numbers, and the text on these pages says what you should see when you repeat a tutorial in the app.

## Get the app

Installers for the desktop app are attached to Studio's releases on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases). Version 1.0.0 is not released yet. A release candidate for it, when there is one, is listed there as a pre-release, with installers of its own. Without one, you can build the app from source, unsigned, as described in the developer guide's [Desktop packages](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/desktop-packaging.md#build-on-the-target-platform), or follow the same workflows from the command line, Python or an AI agent.

Each release carries an installer for macOS on Apple silicon, for Windows and for Linux (a `.deb` package), with a checksum file, `SHA256SUMS.txt`. The installers are not code-signed, because signing needs paid certificates from Apple and from a certificate authority that Windows trusts, which Studio's releases do not have. So macOS stops the app the first time you open it, and Windows warns when you run the setup program. You allow it once; on a Mac that says the app is damaged, you do so with a Terminal command. [Desktop app](../install.md#desktop-app) in Install shows how to check the download against `SHA256SUMS.txt` and how to open the app for the first time on each system.

The app needs the same optional RiboLoop files as the tutorials ([Install](../install.md), steps 4 and 5). When a file is missing, the page that needs it shows the command that sets it up; copy it and run it in a terminal (PowerShell on Windows). Each command shows the licences and asks for your consent before it downloads anything.

## The window

![The ISD Studio window on its Projects page: a sidebar with the project switcher and the pages Projects, Jobs, Single sequence, Predict, Train, Compare and Atlas; a top bar with the project, the dataset in use and a search box; the Projects page of a demonstration project.](img/window.png)

**Sidebar.** At the top, the project switcher shows the active project; choose it to switch project or to create one. The pages are grouped:

- **Workspace:** Projects and Jobs.
- **Models:** Single sequence, Predict, Train and Compare.
- **Atlas:** Atlas.

At the bottom, **Local runtime** says whether the window is connected to its service, and the version of Studio is shown under it.

**Top bar.** The breadcrumb names the active project and the dataset in use, the dataset that Predict, Train and Atlas work on. Choose the dataset's name there to switch to another, or switch on the Projects page. **Search…** opens the command palette, which finds pages, projects, records and Atlas features.

**Keyboard.** ⌘1 to ⌘7 open Projects, Single sequence, Predict, Train, Atlas, Jobs and Compare. ⌘K opens the command palette. ⌘↵ starts the page's main action, such as **Run prediction** or **Train head**; ⌘. asks whether to stop the running job, and ⌘E exports the result. On the Single sequence page, ⌘↵ runs the prediction and ⌘S exports it. On Windows and Linux, use Ctrl instead of ⌘. In prediction results, J and K move to the next and previous record.

## Where results go

Every job and result is stored in the active project, in Studio's data folder, and stays there when you close the app. The export buttons write copies to your Downloads folder: results and saved heads (**Export saved head**) as `isd-studio-results.json` (or `.csv` or `.tsv`), a single-sequence prediction as `isd-studio-prediction.json`, and a comparison report as a new folder named `isd-studio-comparison`. An existing file or folder is never replaced: the next one is numbered, as in `isd-studio-results-2.json`. The page shows where each export went.

## Licences and third-party notices

**Licences and third-party notices** at the bottom of the sidebar opens the licence texts and notices that ship with the app, in your system's text viewer. You can also find it in the command palette, and on macOS under **Help → Licences and Third-Party Notices**.

![The command palette with "licences" typed, offering the entry Licences and third-party notices.](img/notices.png){ width="624" }

The files themselves are in `ISD Studio.app/Contents/Resources/notices/` on macOS, in `/usr/share/doc/isd-studio/` and `/usr/lib/ISD Studio/notices/` on Linux, and in the `notices` folder of the installation folder on Windows. They cover Studio and the components bundled with it. RiboLoop's code, models, heads and SAEs are not bundled; their licences are described in [Licences](../licensing.md).

## Scripts beside the app

The command line, the Python library and the MCP server described in [Scripts and AI agents](../interfaces.md) work on the same data folder, so projects and jobs created there appear in the app and the other way round. They connect to a service by its address. The app's own service listens on a port it chooses when it starts; to reach it from a script, start the app with a fixed port, as the [developer guide](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/desktop-packaging.md#command-line-and-mcp) describes, or close the app and start `isd-studio serve`. The installed app also contains the command line and the MCP server, as `isd-runtime cli` and `isd-runtime mcp`.

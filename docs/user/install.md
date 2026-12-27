# Install ISD Studio

This page sets up ISD Studio from its source code and downloads the RiboLoop model files that the three tutorials use. Everything runs on your own computer. No account or GPU is needed. When there is one, Studio uses an NVIDIA GPU on Linux and Windows and the Apple GPU on a Mac.

!!! note "Version 1.0.0"
    Version 1.0.0 of ISD Studio is on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases), with desktop installers ([Desktop app](#desktop-app)). This guide installs Studio from source with a few terminal commands. The commands were run on macOS 15 on Apple Silicon. They are written to work on Linux and Windows too, but those systems have not yet been tested with this guide.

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
- an internet connection for setup, and about 1 GB of free disk space. On Linux or Windows with an NVIDIA GPU, allow up to about 6.2 GB more for the CUDA build of PyTorch (see [PyTorch builds](#pytorch-builds)).

Check that git and uv work by running `git --version` and `uv --version`. Each should print a version number; RiboLoop setup needs uv 0.11.2 or newer (`uv self update` updates it).

## 1. Download ISD Studio

This copies the source code into a new folder named `ISD-Studio` and moves into it.

```sh
git clone https://github.com/mbzuai-pai/ISD-Studio.git
cd ISD-Studio
```

This gives you the `main` branch, where development continues. To install exactly version 1.0.0, also run `git checkout v1.0.0`.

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

Type `y` and press Enter to continue, or press Enter alone to cancel. Setup then shows which build of PyTorch it chose for your computer, why, and how large it is, and asks once more before downloading it. On a Mac it reads:

```text
PyTorch build: PyTorch 2.9.1 for macOS (CPU and Apple GPU).
Why: On macOS, Studio installs PyTorch's standard build, which runs on the CPU and the Apple GPU (MPS).
Size: about 123 MB to download, about 499 MB once installed (PyTorch, Transformers, the RiboLoop runtime and their dependencies).
Install PyTorch 2.9.1 for macOS (CPU and Apple GPU)? [y/N]
```

On Linux or Windows with a supported NVIDIA GPU it offers the CUDA build, and the CPU build as an alternative:

```text
PyTorch build: PyTorch 2.9.1 with CUDA 12.8.
Why: Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).
Size: about 4.1 GB to download, about 7.1 GB once installed (PyTorch, Transformers, the RiboLoop runtime and their dependencies).
The CPU build instead: about 237 MB to download, about 869 MB once installed.
The CUDA build includes NVIDIA's CUDA libraries (CUDA runtime, cuBLAS, cuDNN, NCCL and others), which NVIDIA licenses under its own terms: ...
Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel]
```

Type `y` for the build shown, or `c` for the smaller CPU build. When it finishes, the last line reads:

```text
RiboLoop is ready for offline prediction. Resources: <your data folder>/providers/riboloop
```

### PyTorch builds

Studio chooses the PyTorch build from what your computer has, and always shows the choice before downloading:

- **macOS:** PyTorch's standard build, which runs on the CPU and the Apple GPU.
- **Linux and Windows with a supported NVIDIA GPU:** the CUDA build (PyTorch 2.9.1 with CUDA 12.8). Supported means a GPU of compute capability 7.0 or newer (Volta and later; 8.0 or newer on ARM Linux) and an NVIDIA driver of branch 525 or newer, NVIDIA's minimum for CUDA 12, as `nvidia-smi` reports it. In WSL 2 that is the Windows driver. After installing, setup checks that PyTorch computes on the GPU and keeps the CUDA build only if it does.
- **Otherwise:** the CPU build. Setup says why, for example which driver branch is needed. With an older driver, `--torch cuda` still tries the CUDA build, with a warning, and keeps it only if the check passes. This version of Studio uses only NVIDIA GPUs and Apple GPUs; AMD and Intel GPUs are not used.

| System | CPU build: download (installed) | CUDA build: download (installed) |
| --- | --- | --- |
| macOS (Apple Silicon) | 123 MB (499 MB installed) | – |
| Linux x86_64 | 237 MB (869 MB installed) | 4.1 GB (7.1 GB installed) |
| Linux ARM (aarch64) | 155 MB (605 MB installed) | 3.7 GB (6.2 GB installed) |
| Windows x86_64 | 157 MB (578 MB installed) | 2.9 GB (4.7 GB installed) |

Each size is the download and, in brackets, the disk space once installed, measured for everything setup installs in the provider environment: PyTorch, Transformers, the RiboLoop runtime and their dependencies. Setup also shows them before it downloads anything. They do not include the checkpoint and head (about 40 MB). The CUDA build is larger because it brings NVIDIA's CUDA libraries, which NVIDIA licenses under its own terms; Studio does not include them in anything it distributes. The CUDA build was set up on Linux with an NVIDIA RTX 5000 Ada (driver branch 570): setup chose it by itself, and predictions and the release checks ran on the GPU. It has not yet been tried on Windows or with a driver older than branch 570; if you try it, please report what you see in a [test report](beta.md#how-to-report).

To install the CPU build on a computer with a supported NVIDIA GPU, add `--torch cpu` to the command, or answer `c` at the prompt:

```sh
uv run --no-sync python -m isd_studio.runtime --install-riboloop --torch cpu
```

Studio never changes the build on its own. If you install an NVIDIA GPU or update its driver later, running setup again says that the GPU could be used and prints the command that switches, `--install-riboloop --torch cuda`; Studio's provider status reports the same. Switching shows the same information and asks first. It builds the new environment next to the old one and removes the old one only once the new one works, so a failed switch leaves the previous build in place. Use `--torch cpu` to switch back.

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

We checked this on macOS 15 by running all three examples inside a macOS sandbox profile that blocked every outgoing network connection for Studio and the programs it starts, apart from connections to Studio's own local service. All three matched their expected output. Offline use has not been checked on Linux or Windows. If you try it, please report what you see in a [test report](beta.md#how-to-report).

### Installing without network access

To set up the RiboLoop provider on a computer without network access, download its packages on a computer that has one, then copy them across. Studio itself (steps 1 to 3), uv 0.11.2 or newer and Python 3.11 must already be on the offline computer: setup cannot download them there.

1. On the connected computer, with the same version of Studio, prepare a *wheelhouse*, a new folder holding exactly the files setup would install for one build and one system:

    ```sh
    uv run --no-sync python -m isd_studio.runtime --riboloop-wheelhouse wheelhouse --torch cpu --target linux-x86_64
    ```

    `--torch` is `cpu` or `cuda`. `--target` names the offline computer's system: `macos-arm64`, `linux-x86_64`, `linux-aarch64` or `windows-amd64`; leave it out when both computers are the same kind. The folder must be new or empty. The command shows the build, its size and, for the CUDA build, NVIDIA's terms, and asks before downloading. It checks every file against the SHA-256 that Studio's lock records. The folder is about as large as the download in the [table above](#pytorch-builds).

2. Copy to the offline computer:
    - the `wheelhouse` folder;
    - from the data folder of a computer where step 4 ran, the checkpoint folder `providers/riboloop/f45fbee7d60a139f7f0a608054e63feb89fb1727` (36 MB) and, from the head folder `providers/riboloop/f3be8025793b921be24a522f036cdd4b0e88faf9`, its `README.md`, `LICENSE` and `10M-Alpha/function/ncrna_class` (about 5 MB). Put them at the same places in the offline computer's data folder.

3. On the offline computer, run step 4 with the wheelhouse:

    ```sh
    uv run --no-sync python -m isd_studio.runtime --install-riboloop --wheelhouse wheelhouse
    ```

    Setup checks that the wheelhouse was prepared by this version of Studio for this kind of computer, and that every file still has the SHA-256 its lock records. It then shows the build it holds, with NVIDIA's terms for the CUDA build, and asks. It installs exactly those files without connecting to the network, and keeps the copied checkpoint and head.

The wheelhouse holds the same separately licensed packages that setup would otherwise download, including NVIDIA's libraries in the CUDA build. Copy it only to computers where you may use them under their licences; see [Licences](licensing.md).

We checked this on macOS 15 on Apple Silicon with the CPU build. Inside the macOS sandbox profile described above, which blocks every outgoing connection, setup ran from a wheelhouse and a prediction followed. The prediction matched the upstream calculation, and the sandbox's log recorded no attempt to connect. On Linux, setup from a CUDA wheelhouse and a prediction ran inside a network namespace with only a loopback interface, with an empty package cache, and a trace recorded no attempt to connect. It has not been checked on Windows.

## Other models and heads

The tutorials use the smallest backbone. Studio's registry lists four RiboLoop checkpoints and all 1,300 released prediction heads, each downloaded on request with its own setup command. See [model resources](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/model-resources.md) and [prediction workflows](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/prediction-workflows.md). Larger checkpoints need more disk space and memory.

## Update or remove Studio

- To update, run `git pull` in the `ISD-Studio` folder, then repeat step 2 with the same options you installed with. If you added the command line and MCP server from [Scripts and AI agents](interfaces.md), that is `uv sync --locked --extra runtime --extra cli --extra mcp`.
- To remove Studio, delete the `ISD-Studio` folder.
- To remove everything Studio downloaded or produced, including your projects and results, delete the data folder from step 3.
- The example runs write to the `runs` folder inside `ISD-Studio`. You can delete it at any time.

## Desktop app

ISD Studio also has a desktop app, described in [The desktop app](desktop/index.md). It runs the same local service and uses the same default data folder, so the resources you set up here are available to it too.

Installers for the desktop app are attached to each of Studio's releases, starting with version 1.0.0, on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases). You can also build the app from source, unsigned, as described in the developer guide's [Desktop packages](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/desktop-packaging.md#build-on-the-target-platform). Without the desktop app, use Studio from the command line, from Python, through its REST API or from an AI agent, as described in [Scripts and AI agents](interfaces.md).

### Download the installer

Each release on the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases) carries three installers and a checksum file, `SHA256SUMS.txt`. Download the installer for your system and the checksum file from that page.

| System | Installer | Installed-app test in CI |
| --- | --- | --- |
| macOS on Apple silicon | `ISD.Studio_<version>_aarch64.dmg` | macOS 15 |
| Windows, x86-64 | `ISD.Studio_<version>_x64-setup.exe` | Windows Server 2025 |
| Linux, x86-64 | `ISD.Studio_<version>_amd64.deb` | Ubuntu 24.04 |

In that test, each installer is installed on a fresh machine of Studio's continuous integration (CI), and the app is started and closed. Those copies were not downloaded with a browser, so the first-launch steps below have not yet been tried on a browser download. There is no installer for Intel Macs or for Windows on Arm.

### Why the installers are not signed

A code signature tells your operating system who published a program. Signing a Mac app that way needs a paid Developer ID from Apple, and signing a Windows program needs a paid certificate from a certificate authority that Windows trusts. Studio's releases do not have these certificates, so the installers are not code-signed. Signed installers may come in a later release.

What this means on each system:

- **macOS.** The app carries only an *ad hoc* signature, which shows that it has not changed since it was built but not who built it, and Apple has not checked it (*notarised* it). The first time you open it, macOS stops it, and you allow it once ([below](#macos)).
- **Windows.** The setup program is not signed. Your browser may warn when you download it, and Windows warns when you run it; you confirm each once ([below](#windows)).
- **Linux.** Nothing changes: the `.deb` package was never signed, and a package installed from a file is not checked against a signature.

On every system, check the download against `SHA256SUMS.txt` before you open it.

### Check the download

`SHA256SUMS.txt` lists a checksum of each installer. A match shows that your file is exactly the one on the release page, not damaged or altered on the way. It does not show who made the file, since the checksum file comes from the same page.

Put the installer and `SHA256SUMS.txt` in the same folder, open a terminal in that folder (PowerShell on Windows) and run the command for your system:

=== "macOS and Linux"

    On macOS:

    ```sh
    shasum -a 256 -c SHA256SUMS.txt --ignore-missing
    ```

    On Linux:

    ```sh
    sha256sum -c SHA256SUMS.txt --ignore-missing
    ```

    Each prints the installer's name followed by `OK`.

=== "Windows PowerShell"

    Replace `<version>` with the version in the installer's file name:

    ```powershell
    (Get-FileHash .\ISD.Studio_<version>_x64-setup.exe).Hash -eq (Select-String x64-setup .\SHA256SUMS.txt).Line.Split(' ')[0]
    ```

    It prints `True`.

Any other result, such as `FAILED`, `False`, `no file was verified` or an error, means that the file does not match or was not found. Check that the installer's file name is the one on the release page, and otherwise delete it and download it again. Do not open an installer that does not match.

### Open the app for the first time

#### macOS

1. Open the `.dmg` and drag **ISD Studio** to **Applications**.
2. Open ISD Studio from Applications. The first time, macOS does not open it and shows a warning instead. Close the warning, without choosing **Move to Trash**. <!-- Not confirmed at 1.0.0: nobody had opened a browser-downloaded copy on a real Mac by hand. Waiting for user reports to check: that a quarantined copy is stopped with a warning, and that the steps below then open it. -->
3. Allow the app. Apple gives these steps, which differ by macOS version ([Open a Mac app from an unknown developer](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac)): <!-- Not confirmed at 1.0.0: nobody had opened a browser-downloaded copy on a real Mac by hand. Waiting for user reports to check: the order on macOS 15 (Open Anyway, password or Touch ID, then Open or Open Anyway if the warning appears again). -->

    | macOS | Steps |
    | --- | --- |
    | 15 Sequoia and later | Choose Apple menu → **System Settings** → **Privacy & Security** and scroll down to **Security**. Click **Open Anyway** and confirm with your login password or Touch ID. If the warning appears again, choose **Open** (or **Open Anyway**). Since macOS 15, Control-clicking the app and choosing **Open** no longer opens an app that is not notarised. |
    | 13 Ventura and 14 Sonoma | The same route through **System Settings** → **Privacy & Security** → **Open Anyway**, or: in the Finder, Control-click the app, choose **Open**, then choose **Open** again in the warning. |
    | 11 Big Sur and 12 Monterey | Choose Apple menu → **System Preferences** → **Security & Privacy** → **General** and click **Open Anyway**, or use Control-click and **Open** as for macOS 13. |

    **Open Anyway** is shown for about an hour after you try to open the app. If it is not there, open the app again first.

4. macOS remembers your choice: from now on, the app opens normally.

If **Privacy & Security** shows no **Open Anyway** for ISD Studio, or the warning says that the app is damaged, remove the quarantine attribute instead. macOS adds this attribute to files downloaded from the internet, and it is what makes macOS check the app on first launch. In Terminal, run: <!-- Not confirmed at 1.0.0: nobody had opened a browser-downloaded copy on a real Mac by hand. Waiting for user reports to check: which warning a quarantined copy shows, whether Open Anyway appears for it, and that this command lets it open. -->

```sh
xattr -dr com.apple.quarantine "/Applications/ISD Studio.app"
```

Then open the app again. This does not depend on which warning macOS showed. It skips the check that macOS makes on first launch, so do it only for an app whose installer matched `SHA256SUMS.txt`.

If the command reports `Permission denied`, the app belongs to an administrator account, for example because copying it to Applications asked for an administrator's password: an administrator runs the same command with `sudo` in front. If it reports `Operation not permitted`, macOS does not let Terminal change apps: turn on Terminal under **System Settings** → **Privacy & Security** → **App Management**, then run the command again. <!-- Not confirmed at 1.0.0: nobody had tried these errors on a real Mac. Waiting for user reports to check: the two error messages and that these remedies clear them. -->

#### Windows

1. Your browser may hold the setup program back when you download it, because few people have downloaded it yet. In Microsoft Edge, choose **Keep** in the download's menu, then **Show more** and **Keep anyway**. Chrome also lets you keep a file it warned about. <!-- Not confirmed at 1.0.0: nobody had opened a browser-downloaded copy on Windows by hand. Waiting for user reports to check: whether Edge and Chrome warn about the download, and the labels. Microsoft documents Keep, Show more, Keep anyway for Edge; Google documents no labels. -->
2. Run `ISD.Studio_<version>_x64-setup.exe`. Microsoft Defender SmartScreen shows **Windows protected your PC**, because the setup program is not signed. Choose **More info**, then **Run anyway**. <!-- Not confirmed at 1.0.0: nobody had opened a browser-downloaded copy on Windows by hand. Waiting for user reports to check: the SmartScreen title and the More info → Run anyway route. Microsoft's documentation names only "Run anyway". -->
3. The setup program installs ISD Studio for your account only, in `%LOCALAPPDATA%\ISD Studio`, without asking for administrator rights.

The app needs Microsoft's WebView2 Runtime, and the installer does not install it. Windows 11 includes it, and Microsoft says that the vast majority of Windows 10 computers have it. Without it, the app does not work: install it from Microsoft's [WebView2 download page](https://developer.microsoft.com/microsoft-edge/webview2/consumer/), then open the app again.

On a computer that an organisation manages, its policy can stop you from keeping the download or continuing past the SmartScreen warning, or block programs that are not signed. If so, ask whoever manages the computer.

On Windows 11, **Smart App Control**, when it is on, blocks a program that is not signed unless Microsoft's service already trusts it, and there is no way to allow a single program. It can be turned off in **Windows Security** → **App & browser control** → **Smart App Control settings**. Turning it off removes that protection for every program, and turning it back on can require resetting or reinstalling Windows ([What is Smart App Control?](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003)).

#### Linux

In the folder with the package, run:

```sh
sudo apt install ./ISD.Studio_<version>_amd64.deb
```

This also installs WebKitGTK, which the app needs. If the package is in your home folder, apt may note that the download is performed unsandboxed as root; that is harmless. Then open ISD Studio from your applications.

If something goes wrong, see [Troubleshooting](troubleshooting.md).

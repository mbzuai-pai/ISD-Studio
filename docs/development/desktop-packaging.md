# Desktop packages

Studio bundles a Tauri 2 webview and a CPython 3.11 FastAPI service. On startup the webview asks the shell to connect to the service. The runtime binds an available loopback port, and the shell checks its health before reporting the connection. The runtime watches its parent's stdin pipe and shuts down on EOF when the window closes or the shell exits.

A package contains the native shell, the built frontend, the frozen service and a `notices` folder. The frozen service executable, `isd-runtime`, is also the setup helper for optional resources and provides the command line and the MCP server ([below](#command-line-and-mcp)). It contains no RiboLoop code, PyTorch, model weights, heads, SAEs, datasets or Atlas evidence. Users acquire those separately under their own terms ([licensing](licensing.md)), and the build fails if any of them reaches the frozen service.

| Target | Package | Installs to | Webview |
| --- | --- | --- | --- |
| Ubuntu 24.04 x86-64 | DEB | `/usr/bin/isd-studio`, `/usr/bin/isd-runtime`, `/usr/lib/ISD Studio/notices/`, `/usr/share/doc/isd-studio/` | System WebKitGTK 4.1, a package dependency |
| macOS 15 arm64 | DMG | `ISD Studio.app`, wherever the user copies it | System WKWebView |
| Windows x86-64 | NSIS, per user | `%LOCALAPPDATA%\ISD Studio` by default, without an administrator prompt | Installed WebView2 runtime; the installer does not deploy it |

## Build on the target platform

Install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/), stable Rust, Node.js 24 and uv 0.11.2. From the repository root:

```sh
uv run --locked --managed-python --python 3.11.15 --no-dev --extra runtime --extra cli --extra mcp --group desktop-build python packaging/build_sidecar.py
cd apps/desktop
npm ci
npm exec -- tauri build --bundles deb -- --locked
```

Use `dmg` on macOS or `nsis` on Windows. Packages are written to `apps/desktop/src-tauri/target/release/bundle/`.

`build_sidecar.py` freezes `packaging/service_entry.py` with PyInstaller from `packaging/isd-runtime.spec`, under the filename Tauri expects for the native Rust target, and then runs `packaging/collect_notices.py`. The spec leaves out build tooling (setuptools and its vendored packages, PyInstaller itself) and test or type-checking tools. It writes `build/sidecar/manifest.json`, which records the source file of every module, data file and native library in the archive.

The Python must be the uv-managed CPython 3.11.15 from python-build-standalone. Its component notices are reviewed in `packaging/licenses/python-standalone/` for the release named in `BUILD`, and the notice step stops if the interpreter comes from another release.

## Licences and third-party notices

`collect_notices.py` writes `apps/desktop/src-tauri/notices/`, which Tauri bundles as a resource:

- `LICENSE` and `LICENSE-DOCS`: Studio's own Apache-2.0 and CC BY 4.0 texts.
- `THIRD-PARTY-NOTICES.txt`: every shipped component by layer, with its version, declared licence, source and numbered licence texts, followed by the deduplicated texts.
- `inventory.json`: the same list in machine-readable form, with the SHA-256 of the frozen service it describes.
- `covered-source/`: the original `.crate` archive of each MPL-2.0 crate, verified against its `Cargo.lock` checksum.
- The Rust toolchain's attribution file.

The inputs are the locked environment, never a hand-kept list:

| Layer | What is listed | How it is resolved |
| --- | --- | --- |
| Python service | CPython and the libraries linked into it; every Python distribution with a file in the archive; the PyInstaller bootloader; OpenSSL linked into cryptography and libffi linked into cffi (both required by the MCP SDK) | The PyInstaller archive is compared with the analysis manifest. Each archived file is attributed by its source path to the interpreter, to Studio or to the installed distribution whose `RECORD` lists it. |
| Native code in the service | Rust crates compiled into pydantic-core, rpds-py and cryptography | Each sdist pinned in `uv.lock` is downloaded, its hash checked, and its `Cargo.lock` resolved for the target. |
| Native shell | The Rust standard library and every registry crate reached through normal or build dependencies | `cargo metadata --locked --filter-platform` for the target. Build-only crates are included conservatively. |
| Frontend | Production npm packages, plus Vite and Rolldown, whose runtime helpers are bundled | `package-lock.json` and the installed packages. |
| Linux only | Tauri's prebuilt GStreamer plugin for `asset://` media, which the bundler adds to every DEB | Its tagged source is downloaded, its `Cargo.lock` hash checked, and its crates resolved for the target. Upstream did not update the plugin's own version in that lock; the unpacked manifest is given the locked version so that `--locked` resolution needs no change. |
| Windows only | The WebView2 loader statically linked by webview2-com-sys; NSIS 3.13 and nsis_tauri_utils 0.6.1 in the setup program | Supplemental texts in `packaging/licenses/`, with the NSIS source location for its CPL-1.0 LZMA module. |

The build fails when the archive differs from its manifest, a file belongs to no distribution, a component has no licence text or declared licence, a site-packages distribution brings native code that has not been reviewed (`RUST_EXTENSIONS` and `OWN_NATIVE_CODE` in the script), the archive contains Windows system DLLs, or it contains RiboLoop, PyTorch, Transformers, Hugging Face Hub, mypy, pytest, ruff, setuptools or PyInstaller modules or a model weight file. `tests/test_package_notices.py` covers these refusals.

On Windows the frozen service includes `vcruntime140.dll` and `vcruntime140_1.dll` from the Python distribution, so it does not depend on the Visual C++ Redistributable. CPython's Windows licence text, which is included, sets the conditions for redistributing them.

### Where users find them

- macOS: **Help → Licences and Third-Party Notices** opens the text. The files are in `ISD Studio.app/Contents/Resources/notices/`.
- Linux: `/usr/share/doc/isd-studio/` and `/usr/lib/ISD Studio/notices/`.
- Windows: the `notices` folder in the installation directory.

The `open_notices` command opens the same file from the interface on every platform.

### Updating them

Update a supplemental text when the Tauri CLI, uv or the pinned Python changes; `packaging/licenses/README.md` lists the source of each. A new native Python dependency needs its embedded components recorded before `REVIEWED_NATIVE` in `collect_notices.py` may include it.

## Installed-app test

Every packaging run builds each package on its target OS. A second hosted VM then installs only that package, as a user would: it installs the DEB, copies the app from the mounted DMG, or runs the per-user NSIS installer. It then:

1. Lists every installed file with its size. It checks that the notices are present, that `inventory.json` describes the installed service byte for byte, that every native program or library is one the notices cover, and that no weight files or provider modules are installed. On macOS it also verifies that the signature seals the whole bundle.
2. Launches the installed executable from an empty working directory with a fresh data directory and confirms a real webview-to-service connection. In the unconfigured window it checks that the setup command is shown. The bundled command line (`isd-runtime cli operations`) must reach that window's service, and the bundled MCP server must complete an MCP handshake over stdio for a project created with that command line.
3. Starts the installed setup helper (`isd-runtime --install-riboloop`) as a separate process and leaves it at its confirmation prompt for 15 seconds. The window and its service must stay up throughout. The helper is then declined, so nothing is downloaded.
4. Requests a native window close. Success requires exit code zero, both runtime processes gone and the port closed.

Steps 2 to 4 run with networking isolated at the process level. A negative control first attempts one outbound connection, which must be recorded, so the record is known to work. The run must then record no attempt at all:

| Target | Isolation | What records an attempt | Not covered |
| --- | --- | --- | --- |
| Linux | A new network namespace with loopback and a dummy default route; name lookups go to the configured DNS server rather than to systemd-resolved's socket | A packet capture of the namespace. Any packet outside loopback, or any DNS packet, fails. | Nothing in the process tree; the WebKitGTK processes are children of the shell. |
| macOS | `sandbox-exec` denying outbound IP connections and mDNSResponder lookups, except loopback | Sandbox denials in the unified log for the shell, the service and Python processes | WebKit's networking and content processes are XPC services outside the sandbox. The content security policy restricts the webview to the app's own resources and the IPC channel. The hosted macOS runners enforce the profile but keep no sandbox reports, so there the run shows that the app works without the network, not that it made no attempt. A Mac that keeps the reports, such as a developer machine, records them. |
| Windows | Windows Firewall outbound block rules for the shell, the service and the WebView2 processes; Windows does not filter loopback | Filtering Platform audit events (5157) for those programs | Other processes |

The logs record OS, architecture, Python version and launch-to-connection time. Cold-start times include one-file extraction.

### When the window seemed to exit during setup

In the first M0 test, the unconfigured window exited with code 0 while the separate setup was running. The M0 record does not say how the window was launched. One mechanism reproduces exactly that result: with `--smoke-test`, the shell closes its window when the test driver writes a line other than a check name or closes stdin, and then exits with code 0. That is how the tests end a run, so a driver that drops the shell's stdin while setup runs elsewhere closes the window without a fault in the app; the shell now says so on stderr. Launched normally, the shell does not read stdin: with stdin closed and the installed helper running beside it, the window stays open. The installed-app test holds stdin open, runs the installed helper concurrently and fails if the window or service exits; the offline validation does the same through the real setup.

## Command line and MCP

The service executable provides the interfaces that the wheel installs as console scripts:

| Command | Equivalent |
| --- | --- |
| `isd-runtime cli ARGS...` | `isd-studio ARGS...` from `isd-studio[cli]` ([local interfaces](local-interfaces.md)) |
| `isd-runtime mcp ARGS...` | `isd-studio-mcp ARGS...` from `isd-studio[mcp]` ([MCP](mcp.md)); in an MCP host's configuration, use the `isd-runtime` path as the command and `mcp` as its first argument |

`isd-runtime` is in `ISD Studio.app/Contents/MacOS/`, `/usr/bin/` and the Windows installation folder. Both interfaces connect to a running service: start the desktop with `ISD_STUDIO_PORT` set and pass that port with `--url`, or run `isd-runtime cli serve`. Without a subcommand the executable remains the desktop's service and setup helper. On Linux, `/usr/bin/isd-studio` is the desktop shell, so the wheel's `isd-studio` command and the DEB's shell share a name; install the wheel in a virtual environment or call the packaged CLI as `isd-runtime cli`.

## Offline validation

Run the **Desktop packaging** workflow manually with **offline** selected. Each target then also downloads the separately licensed RiboLoop runtime, CPU PyTorch, the 10M-Alpha checkpoint, the seed-44 ncRNA head and the RiboLoop-SAE-10M16X-Final dictionary with its backbone and Atlas v2.1 evidence. Only run it for uses that the PolyForm Noncommercial and CC BY-NC terms permit. Nothing it downloads is uploaded or cached.

`packaging/verify_offline.py` drives the installed app:

1. `setup`: with a fresh data directory, the unconfigured window stays open while the installed helper performs the three setup commands in separate processes. The same window then reports the provider, the SAE and complete evidence as ready, without a relaunch. A positive control records an internet address that the provider's Python can reach.
2. `control`, inside the isolation: that address is no longer reachable, and the isolation records the attempt.
3. `offline`, inside the isolation: the installed window predicts the 76-nt yeast tRNA example, exports it, runs an Atlas inspection of feature 296 and exports that result. The isolation must record no attempt. The exported prediction is compared with an independent upstream calculation (`check_riboloop_reference.py`, tolerance 1e-6), and the exported Atlas result with the released SAE and independent attention hooks (`check_atlas.py`).

The checks inside the window call the same native commands as the interface, with fixed inputs, so they do not depend on the interface's markup. They run only with `--smoke-test`.

To repeat the offline run on a Mac from a CI-built DMG, copy the app out of the image into a scratch folder, set `ISD_STUDIO_DATA_DIR` to an empty scratch folder and run, from the repository root:

```sh
python3 packaging/verify_offline.py setup "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
bash packaging/offline/macos-sandbox.sh expect-attempt python3 packaging/verify_offline.py control "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
bash packaging/offline/macos-sandbox.sh expect-none python3 packaging/verify_offline.py offline "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
```

Exports go to the Downloads folder of `HOME`.

## Signing and notarisation

Packages are unsigned unless the repository has the secrets below. Signing steps are skipped without them, for example on pull requests from forks.

| Secret | Content |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 of the **Developer ID Application** certificate and private key, exported as `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Password of that `.p12` |
| `APPLE_SIGNING_IDENTITY` | The identity name, such as `Developer ID Application: Organisation (TEAMID)` |
| `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY` | App Store Connect API issuer ID, key ID and the contents of the `.p8` key, for notarisation |
| `WINDOWS_CERTIFICATE` | Base64 of the code-signing certificate and private key, exported as `.pfx` |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password of that `.pfx` |

Without the secrets, macOS builds are ad-hoc signed (`signingIdentity: "-"` in `tauri.conf.json`). Ad-hoc signing seals the bundle, so Gatekeeper reports only the missing notarisation. It leaves out the hardened runtime: under it, the one-file service cannot load the Python library it extracts at start-up unless that library carries the same Team ID, which an ad-hoc signature does not have.

On macOS the workflow imports the certificate into a temporary keychain and switches Tauri to the Developer ID and the hardened runtime through a generated configuration. PyInstaller then signs every library it embeds in the service with that identity, because the hardened runtime required for notarisation only loads libraries with the same Team ID. Tauri signs the app and the service with the hardened runtime, notarises and staples. Verify the first signed build with `codesign --verify --deep --strict`, `spctl --assess --type execute` and `xcrun stapler validate`. If the service then fails to start, its Python may need the `com.apple.security.cs.allow-unsigned-executable-memory` entitlement.

On Windows the workflow imports the certificate into the runner's user store and passes its thumbprint, SHA-256 and a timestamp server to Tauri. A certificate kept in a hardware module or a cloud signing service needs Tauri's `signCommand` instead.

### Unsigned packages

| Target | What the user sees | What to do |
| --- | --- | --- |
| macOS | The app has an ad-hoc signature that seals the bundle, without the hardened runtime, and is not notarised. Opened after a browser download, macOS reports that it cannot verify the app is free of malware and offers **Done** or **Move to Trash**. | Choose Done, then **System Settings → Privacy & Security → Open Anyway** and confirm. In macOS 15, Control-click → Open no longer bypasses the check. |
| Windows | SmartScreen shows **Windows protected your PC** for the downloaded setup program. | Choose **More info → Run anyway**. The per-user installer needs no administrator rights. |
| Linux | No prompt. A DEB installed from a file is not checked against a repository key. | Install with `sudo apt install ./<package>.deb`. Publishing an apt repository needs a signing key of its own. |

## Not yet covered

macOS Intel, Windows on Arm, Windows client editions, other Linux distributions and GPU execution need separate release validation. The provider setup needs uv and an internet connection; only later use is offline.

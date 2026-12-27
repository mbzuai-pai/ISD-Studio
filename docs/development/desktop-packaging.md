# Desktop packages

Studio bundles a Tauri 2 webview and a CPython 3.11 FastAPI service. On startup the webview asks the shell to connect to the service. The shell starts it with `--desktop` and writes two per-launch secrets to its stdin, one to a line: the service's, which the service records for the person's other local clients and takes as `local`, then the shell's own, which the service keeps in memory alone and takes as the person's ([ADR 0006](../adr/0006-credentials-permissions-and-session-tokens.md), sections 4 and 11). The runtime binds an available loopback port, and the shell checks its health before reporting the connection. The runtime watches its parent's stdin pipe and shuts down on EOF when the window closes or the shell exits; SIGINT and SIGTERM end it the same way. From the moment it is asked to end it has 8 seconds, and at most one more to write why it was ended, less than the 10 the shell waits before killing it, and a second signal, more than 0.3 seconds after the first, ends it at once. In both of those cases it first kills the programs that its predictions and jobs are running.

A package contains the native shell, the built frontend, the frozen service and a `notices` folder. The frozen service executable, `isd-runtime`, is also the setup helper for optional resources and provides the command line and the MCP server ([below](#command-line-and-mcp)). It contains no RiboLoop code, PyTorch, NVIDIA CUDA libraries, model weights, heads, SAEs, datasets or Atlas evidence. Users acquire those separately under their own terms ([licensing](licensing.md)), and the build fails if any of them reaches the frozen service.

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
- `inventory.json`: the same list in machine-readable form, with a digest of the frozen service it describes ([below](#the-service-digest-and-the-signature)).
- `covered-source/`: the original `.crate` archive of each MPL-2.0 crate, verified against its `Cargo.lock` checksum.
- The Rust toolchain's attribution file.

The inputs are the locked environment, never a hand-kept list:

| Layer | What is listed | How it is resolved |
| --- | --- | --- |
| Python service | CPython and the libraries linked into it; every Python distribution with a file in the archive; the PyInstaller bootloader; OpenSSL linked into cryptography and libffi linked into cffi (both required by the MCP SDK) | The PyInstaller archive is compared with the analysis manifest. Each archived file is attributed by its source path to the interpreter, to Studio (`src/isd_studio` and `src/isd_workspace_protocol`) or to the installed distribution whose `RECORD` lists it. |
| Native code in the service | Rust crates compiled into pydantic-core, rpds-py and cryptography | Each sdist pinned in `uv.lock` is downloaded, its hash checked, and its `Cargo.lock` resolved for the target. |
| Native shell | The Rust standard library and every registry crate reached through normal or build dependencies | `cargo metadata --locked --filter-platform` for the target. Build-only crates are included conservatively. |
| Frontend | Production npm packages; the dev dependencies whose output is bundled (Vite and Rolldown runtime helpers, Tailwind's generated CSS, tw-animate-css); modern-normalize 2.0.0, whose rules Tailwind's preflight reproduces in that CSS; the Inter font files committed with the interface | `package-lock.json` and the installed packages. Code a package carries from another publisher is recorded in `EMBEDDED_NPM`; the build fails when the carrying file no longer contains it. A font file in the frontend source must be recorded with its licence text (`VENDORED_FONTS`). |
| Linux only | Tauri's prebuilt GStreamer plugin for `asset://` media, which the bundler adds to every DEB | The release and the plugin hashes the bundler accepts are read from the installed Tauri CLI. The release's tagged source is downloaded, its `Cargo.lock` hash checked, and its crates resolved for the target. Upstream did not update the plugin's own version in that lock; the unpacked manifest is given the locked version so that `--locked` resolution needs no change. |
| Windows only | The WebView2 loader statically linked by webview2-com-sys; NSIS and nsis_tauri_utils in the setup program | The WebView2 SDK release is read from the version resource of the loader in the locked webview2-com-sys crate; the NSIS and nsis_tauri_utils releases from the download addresses in the installed Tauri CLI. Supplemental texts in `packaging/licenses/`, with the NSIS source location for its CPL-1.0 LZMA module. |

These four components come from outside every lockfile, so their licence texts were checked for one release each (`REVIEWED_RELEASES` in `collect_notices.py`). The build fails when the release it finds differs, or when the Tauri CLI no longer records it where `BUNDLER_PATTERNS` expects, with a message naming the entry to update.

The build fails when the archive differs from its manifest, a file belongs to no distribution (a file of a package installed in the base interpreter is attributed to that package, not to CPython), a component has no licence text or declared licence, a site-packages distribution brings native code that has not been reviewed (`RUST_EXTENSIONS` and `OWN_NATIVE_CODE` in the script), the archive contains Windows system DLLs, or it contains RiboLoop, PyTorch, Transformers, Hugging Face Hub, mypy, pytest, ruff, setuptools or PyInstaller modules or a model weight file. `tests/test_package_notices.py` covers these refusals and `tests/test_package_checks.py` the installed-package checks.

On Windows the frozen service includes `vcruntime140.dll` and `vcruntime140_1.dll` from the Python distribution, so it does not depend on the Visual C++ Redistributable. CPython's Windows licence text, which is included, sets the conditions for redistributing them.

### Where users find them

- macOS: **Help → Licences and Third-Party Notices** opens the text. The files are in `ISD Studio.app/Contents/Resources/notices/`.
- Linux: `/usr/share/doc/isd-studio/` and `/usr/lib/ISD Studio/notices/`.
- Windows: the `notices` folder in the installation directory.

The `open_notices` command opens the same file from the interface on every platform.

### Updating them

Update a supplemental text when the Tauri CLI, uv or the pinned Python changes; `packaging/licenses/README.md` lists the source of each. A Tauri CLI update that changes a downloaded tool fails the build until the tool's texts are checked and `REVIEWED_RELEASES` is updated. A new native Python dependency needs its embedded components recorded before `REVIEWED_NATIVE` in `collect_notices.py` may include it.

## Installed-app test

Every packaging run builds each package on its target OS. A second hosted VM then installs only that package, as a user would: it installs the DEB, copies the app from the mounted DMG, or runs the per-user NSIS installer. It then:

1. Lists every installed file with its size. It checks that the notices are present, that `inventory.json` describes the installed service (by a digest that its code signature does not change, and a copy with one byte changed must not match), and that no weight files, provider modules (RiboLoop, PyTorch, Transformers, or the `nvidia` and `triton` packages of PyTorch's CUDA build) or NVIDIA CUDA libraries (`libcudnn*`, `cublas*.dll` and the like, by file name) are installed. Every native program or library must be one the notices cover, matched by content where it is not built in the same run: the service by its digest in `inventory.json`, the GStreamer plugin by the hashes the Tauri bundler accepts, and the Windows uninstaller by its NSIS signature. It then checks the code signature (`check_signature.py`). A signed build of macOS or Windows needs a valid signature by the signer pinned in `packaging/signers.json`. Any other build, an unsigned release included, must be unsigned; on macOS it still carries an ad hoc signature that seals the whole bundle ([below](#the-service-digest-and-the-signature)).
2. Launches the installed executable from an empty working directory with a fresh data directory and confirms a real webview-to-service connection. In the unconfigured window it checks that the setup command is shown. The bundled command line (`isd-runtime cli operations`) must reach that window's service, and the bundled MCP server must complete an MCP handshake over stdio for a project created with that command line.
3. Starts the installed setup helper (`isd-runtime --install-riboloop`) as a separate process and leaves it at its confirmation prompt for 15 seconds. The window and its service must stay up throughout. The helper is then declined, so nothing is downloaded.
4. Requests a native window close. Success requires exit code zero, both runtime processes gone and the port closed.

Steps 2 to 4 run with networking isolated at the process level, after two controls (`packaging/offline/probe.py`). A positive control connects to an internet address outside the isolation, so the network is known to be reachable. A negative control then tries the same connection inside the isolation: it must be refused with a permission error where the isolation refuses (macOS, Windows), and it must be recorded where a recorder exists. A pass does not show the same thing on each OS:

| Target | Isolation | What records an attempt | What a pass shows | Not covered |
| --- | --- | --- | --- | --- |
| Linux | A new network namespace with loopback and a dummy default route; name lookups go to the configured DNS server rather than to systemd-resolved's socket | A packet capture of the namespace. Any packet outside loopback, or any DNS packet, fails. | **No attempt**: nothing the app started sent a packet or a name lookup outside loopback. | Nothing in the process tree; the WebKitGTK processes are children of the shell. |
| macOS | `sandbox-exec` denying outbound IP connections and mDNSResponder lookups, except loopback | Sandbox denials in the unified log for the shell, the service and Python processes. The hosted runners enforce the profile but keep no denial log; a Mac that keeps it, such as a developer machine, records them. | **Works with the network denied.** Not that no attempt was made: a process that tried, was refused and carried on would still pass on the runners. | WebKit's networking and content processes are XPC services outside the sandbox; the content security policy restricts the webview to the app's own resources and the IPC channel. See the second run below. |
| Windows | Windows Firewall outbound block rules for the shell, the service and the WebView2 processes; Windows does not filter loopback | Filtering Platform audit events (5157) for those programs | **No connection attempt by those programs.** | Name lookups, which the DNS Client service makes for them; other processes. |

On macOS the app runs a second time without the sandbox, with the network available, under a packet capture that records the sending process of each packet (pktap, `macos-sandbox.sh observe-none`). The capture covers WebKit's processes too and must attribute no packet outside loopback to the shell, the service, Python or WebKit. It counts only where the positive control showed the capture attributing the probe's own packets; in GitHub Actions the step fails if it did not, so the evidence cannot disappear unnoticed. Name lookups are sent by mDNSResponder for the asking process and are not attributed. Each wrapper ends with a `RESULT:` line that states which of these was shown.

On Windows the shell starts WebView2 with `--disable-background-networking` and `--disable-component-update` (`additionalBrowserArgs` in `tauri.conf.json`, together with the features wry disables by default: `msWebOOUI`, `msPdfOOUI`, `msSmartScreenProtection`). Without them, WebView2 with a fresh profile sent DNS queries and two connection attempts to a Microsoft address on port 443 while starting. The firewall script adds its own block rule for every listed program and lists the rules a program already has. An earlier version skipped any program that already had a rule; the runner image has an inbound allow rule for `msedgewebview2.exe` ("Microsoft Edge (mDNS-In)"), so WebView2 was not blocked in runs before this change.

The wrappers leave the machine as they found it. The macOS and Linux scripts stop their observers (`tcpdump`, `log stream`) by process ID and remove their temporary files on every exit, an interrupt included (`tests/test_offline_isolation.py`). The Windows script saves the firewall profiles and the audit policy, and restores them and removes its block rules on every exit, an error or Ctrl-C included; only a forced kill leaves its rules, in a group named `ISD offline <id>`. The CI steps fail if an observer or rule is left behind.

The logs record OS, architecture, Python version and launch-to-connection time. Cold-start times include one-file extraction.

### The service digest and the signature

A signed build signs the service after `collect_notices.py` has described it: Tauri signs it with the Developer ID on macOS and with Authenticode on Windows, which changes the file. So `inventory.json` records a digest that covers every byte of the file except those that signing writes (`packaging/service_digest.py`). The same Python code computes it on the build machine and on the test machine, and refuses a file whose layout it cannot account for:

| Format | Digest (`digest_method`) |
| --- | --- |
| Windows (PE) | The Authenticode digest (`authenticode-sha256`). The file is hashed without its checksum field, the certificate-table entry of the data directory and the certificate table, which must be the last thing in the file. An unsigned file is hashed with the zero padding to 8 bytes that a signing tool adds before the table. Everything between the headers and the table, the data after the last section included, is hashed in file order. |
| macOS (64-bit Mach-O, one architecture) | The file up to its code signature (`macho-without-signature-sha256`), with the three size fields that signing rewrites set to zero: the `__LINKEDIT` segment's `vmsize` and `filesize` and `LC_CODE_SIGNATURE`'s `datasize`. The signature and `__LINKEDIT` must both end at the end of the file, so nothing can follow the signature unhashed. A Mach-O without a signature is refused, since every arm64 executable is signed at least ad hoc. |
| Linux (ELF) | The SHA-256 of the whole file (`sha256`). Linux packages are not signed. |

The code-directory hash (cdhash) is not used: it depends on the signing identity and flags. `codesign --remove-signature` gives the same answer as the Mach-O digest on the real service, but it runs only on macOS, while the Python digest is also tested in CI on Linux (`tests/test_service_digest.py`, which also checks the PE digest against a second implementation written in the order of the Authenticode specification). The installed-app test changes one byte near the start, in the middle and near the end of what the digest covers, and requires each copy to fail.

The signature is checked on its own (`packaging/check_signature.py`), against signers pinned in the repository: `packaging/signers.json` holds the Apple Team ID (`apple_team_id`) and the Windows certificate's subject (`windows_subject`). That file changes only by pull request, never through the build or the `release` environment, so a valid signature by another certificate still fails. Both values are empty until the owner records them. Whether the build had to be signed is the `version` job's decision (`ISD_BUILD_MODE`, [Signed or unsigned](#signed-or-unsigned-the-switch)): `signed`, `unsigned-release` or `unsigned`. Any other value, an empty one included, fails. Then:

- **A signed build** fails while the pinned value for its system is empty, with a message naming the file. Otherwise every checked file must carry a valid signature by the pinned signer.
  - macOS checks the app and the service. `codesign --verify --deep --strict` must pass, `TeamIdentifier` must equal `apple_team_id`, the first `Authority` must be a `Developer ID Application:` certificate, and the hardened runtime must be on.
  - Comparing the Team ID does not depend on how `APPLE_SIGNING_IDENTITY` names the identity. `codesign` accepts the full name (`Developer ID Application: Organisation (TEAMID)`, which is recommended), a part of it that is unique in the keychain, or the certificate's SHA-1 hash.
  - Windows checks the setup program, the shell, the service and the uninstaller. `Get-AuthenticodeSignature` must report `Valid` and the signer certificate's subject must equal `windows_subject`. The subject is used, not the thumbprint, because a certificate from a signing service is replaced often.
- **An unsigned release, and any other build,** is reported as unsigned. On macOS the ad hoc signature must still seal it; on Windows no file may be signed. An unsigned release also says that it is unsigned because `signed_release` is false in `signers.json`.
- **On macOS, a signed build** must also pass Gatekeeper's distribution check (`syspolicy_check distribution`), which needs a Developer ID signature with a Team ID and notarisation. It runs after the launch tests. Any other build is expected to fail that check, and the result is shown. Every macOS build also prints, for information, `spctl --assess --type execute -vv` (exit 0 when Gatekeeper allows the app, 3 when policy denies it) and `xcrun stapler validate -v` (exit 0 for a valid stapled ticket).
- **On macOS, for information only,** a last step shows what Gatekeeper says about the build once downloaded. It copies the DMG and gives the copy the quarantine attribute as Safari writes it, then prints `spctl` for the DMG and, for the app copied out of it, the quarantine attribute, `spctl` and `syspolicy_check`. That step can never fail the job.

The digest and both signed paths were run with certificates made inside a temporary copy of the workflow, without a secret or an environment ([release checklist](release-checklist.md#release-blockers-found-while-preparing-this-checklist), blocker 1). On Windows the copy used a self-signed certificate, trusted on the test machine only. On macOS it used a self-signed identity with the hardened runtime. A self-signed identity has no Team ID, so the macOS signature check fails closed there. A Developer ID signature, notarisation and Gatekeeper's distribution check have not run.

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
2. `control`, inside the isolation: the provider's Python is refused on that address (macOS, Windows) or its attempt is captured (Linux).
3. `offline`, inside the isolation: the installed window predicts the 76-nt yeast tRNA example, exports it, runs an Atlas inspection of feature 296 and exports that result. The isolation must record no attempt; the table above says what that shows on each OS, and on macOS the run is repeated under the packet capture. The exported prediction is compared with an independent upstream calculation (`check_riboloop_reference.py`, tolerance 1e-6), and the exported Atlas result with the released SAE and independent attention hooks (`check_atlas.py`).

The checks inside the window call the same native commands as the interface, with fixed inputs, so they do not depend on the interface's markup. They run only with `--smoke-test`.

To repeat the offline run on a Mac from a CI-built DMG, copy the app out of the image into a scratch folder, set `ISD_STUDIO_DATA_DIR` to an empty scratch folder and run, from the repository root. Each control passes what it found to the run after it through files named after `ISD_SANDBOX_STATE`; without it nothing is carried over.

```sh
export ISD_SANDBOX_STATE="<scratch>/sandbox-state"
python3 packaging/verify_offline.py setup "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
bash packaging/offline/macos-sandbox.sh expect-attempt python3 packaging/verify_offline.py control "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
bash packaging/offline/macos-sandbox.sh expect-none python3 packaging/verify_offline.py offline "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
bash packaging/offline/macos-sandbox.sh observe-attempt python3 packaging/offline/probe.py connect
bash packaging/offline/macos-sandbox.sh observe-none python3 packaging/verify_offline.py offline "<scratch>/ISD Studio.app/Contents/MacOS/isd-studio"
```

The packet capture needs administrator rights. Without them, outside GitHub Actions, `observe-attempt` prints a NOTE that the capture is unavailable and `observe-none` is skipped with a NOTE.

Exports go to the Downloads folder of `HOME`.

## Releases

A pushed `v*` tag builds the three packages, runs the installed-app test on each and, once all of those jobs have passed, creates a **draft** GitHub release for the tag. Publishing the draft is the owner's decision; the workflow never publishes. The [release checklist](release-checklist.md#1-cut-the-release) gives the owner's steps.

### Signed or unsigned: the switch

Signing is optional, and off. `packaging/signers.json` holds the switch, changed only by pull request, like the pinned signers beside it:

| `signed_release` | A pushed `v*` tag builds |
| --- | --- |
| `false`, the repository's value | **An unsigned release.** No build job requests an environment or reads a signing secret. The installed-app test applies the unsigned rules: a valid ad hoc signature that seals the app on macOS, no signature on Windows. It states that the release is unsigned because of that file. |
| `true` | **A signed release**, as [below](#signing-and-notarisation): macOS and Windows build in the `release` environment and must carry the signers pinned in the same file. It fails while they are empty. |

A manual run with **sign** is a signed build whatever the switch says, so that signing can be rehearsed before it is switched on. Pull requests, pushes to `main` and other manual runs are unsigned. The `version` job takes this decision once (`packaging/release_mode.py`) and prints it, and the later jobs read its outputs through `needs`, because a job's `environment` cannot read a file. The condition does not protect the signing secrets: a pull request can change it, or the workflow. The `release` environment's own rules do (only `v*` tags may deploy to it, and reviewers must approve).

### Checks on a release tag

On a pushed `v*` tag, before anything is built, the `version` job also:

- requires the tagged commit to be on `main`: GitHub's compare API must report `main` ahead of the commit, or identical (`release_files.py on-main`);
- writes the release notes once and fails if they are not ready. For `1.0.0`, that means a `CHANGELOG.md` entry still marked as a draft: "draft" or "not released" in its heading, or a "Before release" note. The message says what to remove.

These catch mistakes, such as a tag on a branch commit or a forgotten draft label. They do not stop someone with write access: a tag runs the workflow of the commit it points to, so a tag on a branch whose workflow has had the check removed would still draft a release. Tag rules limit who can push `v*` tags ([release checklist](release-checklist.md#protect-the-release-tags-optional)). When the `version` job fails, nothing is built or installed.

### The draft release

The job **Draft release** runs only for a pushed `v*` tag, and only after every other job of the run has passed: `rustfmt`, `version`, every `Build` and every `Installed app`. (`Offline workflows` runs only by hand.) It alone may write to the repository (`contents: write`); every other job only reads. One draft job runs at a time per tag, and none is cancelled. It uses the job's own token and `gh`, with no third-party action, and `packaging/release_files.py`:

1. It renames the three tested installers to the names GitHub serves, since GitHub turns spaces in asset names into dots: `ISD.Studio_<version>_amd64.deb`, `ISD.Studio_<version>_aarch64.dmg` and `ISD.Studio_<version>_x64-setup.exe`. It writes `SHA256SUMS.txt` for them, which `sha256sum -c SHA256SUMS.txt` or `shasum -a 256 -c SHA256SUMS.txt` checks in the download folder. Any other set of files fails.
2. It writes the notes:
   - One line says whether the installers are signed, and links the install guide's first-launch steps (`docs/user/install.md#desktop-app` at the tag).
   - A pre-release then gets a second line, "This is a release candidate. How to give feedback:", with the visible placeholder *to be filled in before publishing*. The maintainer replaces it in the draft before publishing.
   - Then comes the `CHANGELOG.md` entry headed with the version, with its relative links made absolute at the tag. A release refuses an entry still marked as a draft. A pre-release without an entry of its own uses the entry of the release it leads to (`1.0.0` for `1.0.0-rc.1`), introduced as "the draft entry for 1.0.0" while it is one. Without any entry, the notes link `CHANGELOG.md`.
3. It requires the tag to point, now, to the commit this run built, following an annotated tag to its commit. A tag deleted and created again on another commit while the run was building gets no draft from this run.
4. It fails if a release or draft for the tag already exists, and never replaces one. To draft again, delete the old draft and re-run the job.
5. It creates the draft (`gh release create --draft --verify-tag`), titled `ISD Studio <version>`. A version with a pre-release part, such as `1.0.0-rc.1`, makes a pre-release; `release_files.py prerelease` is the one rule for this and for the notes.
6. It reads the draft back. The draft must hold exactly those four files, with the same sizes and the SHA-256 that GitHub reports for each. Then it checks the tag again.

If GitHub drops a job for lack of a runner, `gh run rerun <run-id> --failed` runs it again together with the jobs after it, the draft release included.

The Python wheel and source distribution are not attached. The **CI** workflow builds them for pull requests and `main`, but not for tags, so the release job would have to build them again: those files would not be the ones CI checked. No guide tells users to install Studio from a wheel, either. The user guide installs from the source with `uv sync --locked`, which pins every dependency, and every GitHub release already carries the source archive of its tag.

## Signing and notarisation

Signing is switched off ([the switch](#signed-or-unsigned-the-switch)). Everything below stays in the workflow, so that it can be turned on without rework: the owner sets up what follows, then sets `signed_release` to `true` by pull request.

Only signed builds are signed: a pushed `v*` tag while `signed_release` is `true`, or a manual run of **Desktop packaging** with **sign** selected. Their macOS and Windows build jobs run in a GitHub environment named `release`, and the signing and notarisation steps run only there. Pull requests, pushes to `main`, other manual runs and unsigned releases use no environment and build unsigned packages, exactly as without secrets: cargo build scripts, npm packages and PyInstaller hooks of an unreviewed change never run beside an unlocked signing keychain. A signed build fails at once if any signing secret for its platform is missing.

The repository owner sets this up once (the workflow creates none of it):

1. Protect the release tags with two tag rulesets (**Settings → Rules → Rulesets → New ruleset → New tag ruleset**), each targeting tags that match `v*`, with enforcement **Active**. The first has **Restrict creations**, with the **Repository admin** role (or a team of the people who cut releases) on its bypass list. A bypass list takes roles, teams and apps, not individual people, and an empty one would stop everyone, the owner included, from pushing a release tag. The second has **Restrict updates** and **Restrict deletions** and no bypass, so nobody can move or delete a release tag without first disabling it. Without the first, anyone with write access can push a `v*` tag on any commit, and the environment's tag rule would let it through. The [release checklist](release-checklist.md#protect-the-release-tags-optional) gives the steps.
2. In **Settings → Environments**, create the environment `release`.
3. Under **Deployment branches and tags**, choose **Selected branches and tags** and add the tag rule `v*`, plus `main` if manual signed runs from `main` are wanted.
4. Add **Required reviewers**, so that every release job waits for approval. Tick **Prevent self-review**, so the person who pushed the tag or started the run cannot approve it, and untick **Allow administrators to bypass configured protection rules**.
5. Add the secrets below as **environment secrets** of `release`. Do not add them as repository or organisation secrets, which every workflow run could read.
6. By pull request, record the Apple Team ID and the Windows certificate's subject in `packaging/signers.json`, and set `signed_release` to `true`. A signed build fails its installed-app test while the signers are empty.

| Secret | Content |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 of the **Developer ID Application** certificate and private key, exported as `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Password of that `.p12` |
| `APPLE_SIGNING_IDENTITY` | The identity name, such as `Developer ID Application: Organisation (TEAMID)`. A unique part of it or the certificate's SHA-1 hash also signs; the installed-app test checks the Team ID pinned in `packaging/signers.json`, not this value |
| `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY` | App Store Connect API issuer ID, key ID and the contents of the `.p8` key, for notarisation |
| `WINDOWS_CERTIFICATE` | Base64 of the code-signing certificate and private key, exported as `.pfx` |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password of that `.pfx` |

Without the secrets, macOS builds are ad-hoc signed (`signingIdentity: "-"` in `tauri.conf.json`). Ad-hoc signing seals the bundle, so Gatekeeper reports only the missing notarisation. It leaves out the hardened runtime: under it, the one-file service cannot load the Python library it extracts at start-up unless that library carries the same Team ID, which an ad-hoc signature does not have.

On macOS the workflow imports the certificate into a temporary keychain and switches Tauri to the Developer ID and the hardened runtime through a generated configuration. PyInstaller then signs every library it embeds in the service with that identity, because the hardened runtime required for notarisation only loads libraries with the same Team ID. Tauri signs the app and the service with the hardened runtime, notarises and staples. Verify the first signed build with `codesign --verify --deep --strict`, `spctl --assess --type execute` and `xcrun stapler validate`. If the service then fails to start, its Python may need the `com.apple.security.cs.allow-unsigned-executable-memory` entitlement.

On Windows the workflow imports the certificate into the runner's user store and passes its thumbprint, SHA-256 and a timestamp server to Tauri. A certificate kept in a hardware module or a cloud signing service needs Tauri's `signCommand` instead. Publicly trusted code-signing certificates issued since 1 June 2023 keep their private key in hardware and cannot be exported as a `.pfx`, and earlier ones (valid for at most 39 months) have expired. So a signed Windows release needs that path, or a self-hosted runner with the certificate's token ([release checklist](release-checklist.md#signing-material)).

### What runs beside the keys

A signed build restores and saves no npm, uv or cargo cache. A cache entry written by another run, for example of a pull request merged into `main`, would otherwise bring that run's files into the job that holds the keys, so signed builds start from an empty cache and take longer. Right after `tauri build`, before any later step, the build job deletes the temporary keychain, the notarisation key file, the generated signing configuration and, on Windows, every certificate the import added: the signing certificate with its private key, and any CA certificate from the same `.pfx`, which Windows puts in the user's intermediate store. It fails if any of them is still there. These steps also run after a failed step or a cancellation.

Every third-party action in the repository's workflows is pinned to a full commit SHA, with its version in a trailing comment. GitHub's own `actions/*` stay on their major version tags. `tests/test_workflow_actions.py` fails on a third-party action without a full SHA. To move a pin:

1. List the tag in the action's own repository, with `git ls-remote --tags https://github.com/<owner>/<action>.git '<tag>*'`. For an annotated tag, use the line ending in `^{}`: that is the commit, while the other line is the tag object.
2. Check that the commit is on the action's default branch. `gh api repos/<owner>/<action>/compare/<sha>...<default-branch>` must report `ahead` or `identical`.
3. Read the changes since the old commit, then replace the SHA and the comment together.

The build tools of the tagged commit still run in the job that signs: npm packages, cargo build scripts and PyInstaller hooks. Signing is part of the PyInstaller and Tauri steps, so taking it into a job of its own needs more than moving steps (see **Not yet covered**).

### Unsigned packages

Every release is unsigned while `signed_release` is `false`. The table says what users see; the release notes link the install guide's steps.

| Target | What the user sees | What to do |
| --- | --- | --- |
| macOS | The app has an ad-hoc signature that seals the bundle, without the hardened runtime, and is not notarised. A browser marks the downloaded DMG with the quarantine attribute, and the app copied out of the DMG keeps it. Gatekeeper rejects such a copy (`spctl` exit 3, in every installed-app job's information step), so macOS does not open it the first time. | Allow it in **System Settings → Privacy & Security → Open Anyway**, as the [install guide](../user/install.md#desktop-app) describes. In macOS 15, Control-click → Open no longer bypasses the check. |
| Windows | SmartScreen shows **Windows protected your PC** for the downloaded setup program. | Choose **More info → Run anyway**. The per-user installer needs no administrator rights. |
| Linux | No prompt. A DEB installed from a file is not checked against a repository key. | Install with `sudo apt install ./<package>.deb`. Publishing an apt repository needs a signing key of its own. |

## The window

`src-tauri/tauri.conf.json` opens the window at 1360 × 860 and lets it shrink to 640 × 512, never larger than the screen has room for (`preventOverflow`). On macOS the window has no title bar of its own: the title row of the page is at its top edge, and the system draws its three buttons over it (`titleBarStyle`, `hiddenTitle`, `trafficLightPosition`). On Windows and Linux the system draws its own title bar above the page.

**Why the page may drag the window.** The capability `workspace` allows `core:window:allow-start-dragging` beside Tauri's defaults. Without a title bar the title row has to move the window, and Tauri moves it for an element that carries `data-tauri-drag-region`, but only with this permission. It allows a drag and nothing else: the page cannot move, size or close the window by itself. The title row of version 2.0 carries the attribute on macOS alone (`movesWindow` in `src/workspace/context.tsx`). Version 1's top bar and the head of its sidebar carry it on every system. They did so before the permission was given, so with it they move the window too, on Windows and Linux as well, where the system's own title bar already does.

### What the window does not do yet

- **It does not zoom.** `Mod+=`, `Mod+-` and `Mod+0` do nothing: Tauri's own zoom keys are off (`zoomHotkeysEnabled`, as by default), and Studio's zoom (design system, section 8) is still to be built. Until then larger text needs the system's display settings.
- **A double click on the title row always zooms.** macOS has a setting for what a double click on a title bar does (System Settings, Desktop & Dock), and Studio does not read it.
- **The place of the three buttons does not follow the SDK.** Where `trafficLightPosition` puts them depends on the macOS SDK that Studio is built with. The value is set for the present one, that of GitHub's macOS 15 machines: there the middle of the buttons is the middle of the 44 px row. An app built with the macOS 27 SDK has them 4 px higher and further apart, 16 to 76 px from the left and not 16 to 70 (measured on macOS 26). A build with a later SDK has to be looked at once.
- **A window that is not in front cannot be moved in one go.** The first press on its title row only brings it forward (a limit of Tauri), and the next one moves it.

## Not yet covered

macOS Intel, Windows on Arm, Windows client editions, other Linux distributions and GPU execution need separate release validation. The provider setup needs uv and an internet connection; only later use is offline.

A Developer ID signature, notarisation and a signature from a Windows signing service have never run.

Signing still happens in the build job. A separate signing job, with no third-party code and no cache, would take the unsigned build and sign it. On macOS, PyInstaller signs the libraries inside the one-file service as it assembles it, so a later job cannot reach them. That job would have to assemble the service again, or the service would have to become a folder of files. On Windows, the two executables and the uninstaller inside the NSIS installer are signed before NSIS packs them, so that job would have to run Tauri's bundling step (`tauri bundle`) or NSIS itself.

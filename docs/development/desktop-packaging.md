# Desktop packaging prototype

Studio bundles a Tauri 2 webview and a CPython 3.11 FastAPI service. On startup the webview asks the shell to connect to the service. The runtime binds an available loopback port, and the shell checks its health before reporting the connection. The runtime watches its parent's stdin pipe and shuts down on EOF when the window closes or the shell exits.

## Build on the target platform

Install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/), stable Rust, Node.js 24 and uv. From the repository root:

```sh
uv run --locked --no-dev --python 3.11 --extra runtime --group desktop-build python packaging/build_sidecar.py
cd apps/desktop
npm ci
npm exec -- tauri build --bundles deb -- --locked
```

Use `dmg` on macOS or `nsis` on Windows. PyInstaller freezes the runtime for the native Rust target. Tauri embeds that executable and the built frontend. Packages are written to `apps/desktop/src-tauri/target/release/bundle/`.

## Installation test

Each build runs on its target OS. A second hosted VM downloads only that OS's installer and checks out the smoke script. It installs the DEB, copies the app from the mounted DMG, or runs the per-user NSIS installer. The script launches the installed executable from an empty working directory, confirms a real webview-to-service connection, reads `/health` independently and requests a native window close. Success requires exit code zero, both the sidecar and service processes gone, and the port closed. The logs record OS, architecture, Python version and launch-to-connection time.

| Candidate target | Package | Environment covered |
| --- | --- | --- |
| Ubuntu 24.04 x86-64 | DEB | WebKitGTK 4.1 and an X11 display under Xvfb |
| macOS 15 arm64 | DMG | Apple Silicon with the system WKWebView |
| Windows x86-64 | NSIS | Windows Server 2025 runner with WebView2 installed |

These CPU-only packages test the desktop lifecycle. macOS notarization, trusted Windows signing, Windows client editions and other OS/architecture combinations require separate release validation. Cold-start times include one-file extraction. The prototype contains no model weights.

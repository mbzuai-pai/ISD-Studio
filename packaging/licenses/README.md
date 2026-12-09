# Supplemental upstream notices

`packaging/collect_notices.py` reads licence texts from the installed Python, npm and Cargo packages and from the interpreter itself. The files here cover what those packages do not supply: crates and npm packages published without a licence file, code that a package embeds from another publisher, the libraries linked into the Python distribution and the Windows installer program. Each file is the unmodified upstream text from the source below.

| File | Source |
| --- | --- |
| `alloc-stdlib.txt` | [Upstream text](https://raw.githubusercontent.com/dropbox/rust-alloc-no-stdlib/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) |
| `dlopen2.txt` | [Upstream text](https://raw.githubusercontent.com/OpenByteDev/dlopen2/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE) |
| `webview2-rs.txt` | [Upstream text](https://raw.githubusercontent.com/wravery/webview2-rs/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) |
| `libappindicator-sys.txt` | [Upstream text](https://raw.githubusercontent.com/tauri-apps/libappindicator-rs/d9cfa26a20f9f1f91869d0253acd7d5adeda9999/LICENSE-MIT) |
| `objc2.txt` | [Upstream text](https://raw.githubusercontent.com/madsmtm/objc2/b98d2a3e0f7b7adf83cf12c16e834752f16b0b51/LICENSE-MIT.txt) |
| `objc2-upstream.md` | [Upstream text](https://raw.githubusercontent.com/madsmtm/objc2/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md) |
| `jni-sys-macros.txt` | [Upstream text](https://raw.githubusercontent.com/jni-rs/jni-sys/64d77b7a5f119d7b55b4e2c169a4668067ff59e6/LICENSE-MIT) |
| `react-remove-scroll-bar.txt` | [Upstream text](https://raw.githubusercontent.com/theKashey/react-remove-scroll-bar/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE); the npm package (a dependency of the Radix dialog) is published without it |
| `modern-normalize.txt` | [Upstream text](https://raw.githubusercontent.com/sindresorhus/modern-normalize/c997a1e1d37aadbf9b6bc46ed396e7d9ebc8632f/license) of modern-normalize 2.0.0, whose rules Tailwind's preflight reproduces in the frontend CSS (`EMBEDDED_NPM` in `collect_notices.py`) |
| `MPL-2.0.txt` | [Upstream text](https://raw.githubusercontent.com/spdx/license-list-data/v3.26.0/text/MPL-2.0.txt) |
| `WebView2-LICENSE.txt`, `WebView2-NOTICE.txt` | `LICENSE.txt` and `NOTICE.txt` from [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47). The x64 `WebView2LoaderStatic.lib` in webview2-com-sys 0.39.1 matches that SDK package. |
| `NSIS-COPYING.txt` | [NSIS 3.13 `COPYING`](https://raw.githubusercontent.com/kichik/nsis/a4ba28e60bd9e7c271cd2bfc1558889ce3355653/COPYING), the version the Tauri CLI downloads to build the Windows setup program. |
| `nsis-tauri-utils-MIT.txt`, `nsis-tauri-utils-Apache-2.0.txt` | [nsis_tauri_utils v0.6.1](https://github.com/tauri-apps/nsis-tauri-utils/tree/0e7fc3e4bb8abef88a58c2f8a0644c75bf4334ab), the plug-in in the same setup program. |
| `python-standalone/` | Component notices of the [python-build-standalone release](https://github.com/astral-sh/python-build-standalone/releases) named in `python-standalone/BUILD`, as linked into CPython 3.11 on the three targets. The interpreter's own `LICENSE.txt` is read from the Python used for the build. The notice generator stops if that Python comes from a different release. |

When the Tauri CLI, uv or the pinned Python changes, compare these versions with the build log and update the files and this table. The notice generator reads the WebView2 SDK, NSIS and nsis_tauri_utils releases from the build and stops when one differs from `REVIEWED_RELEASES` in `collect_notices.py`.

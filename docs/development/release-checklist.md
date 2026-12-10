# v1.0 release checklist

This page tracks [issue #27](https://github.com/mbzuai-pai/ISD-Studio/issues/27) (S22): every item of the [v1.0 definition of done](v1.0-plan.md#10-v10-definition-of-done) and every acceptance criterion of #27, with the evidence for each, what remains and who must act. A maintainer reviews it, the licensing decision and the open blockers before approving the release (#27).

**State on 2026-12-10, `main` at `ee6ff7f`** (#78, #79 and #80 merged). Update a row when its evidence lands; link the pull request, run or document, never a summary of it.

| Status | Meaning |
| --- | --- |
| **Done** | The evidence is on `main` or in a linked CI run. |
| **Final run** | Evidence exists for an earlier commit. The final validation run on the release commit must confirm it. |
| **Open PR** | The evidence is in an open pull request. |
| **Owner** | Waits on the repository owner; the action is named in [Owner actions](#owner-actions). |
| **Not done** | Nobody has done it yet. |

## What stands between `main` and v1.0.0

1. **The final validation run** on `main` ([#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78) has merged). It refreshes the committed ledgers and must settle D13.
   The manual offline packaging run passes on `main` again ([48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683), attempt 3; see row 13). It must pass once more on the release commit.
2. **Documentation.** [#79](https://github.com/mbzuai-pai/ISD-Studio/pull/79) has merged. At the release, rewrite the notes that say no installer is published yet. Keep the promise of signed macOS and Windows installers only if signing works by then ([blocker 4](#release-blockers-found-while-preparing-this-checklist), [version places](#places-that-state-the-version)).
3. **Blocker 1: the installed-app test on a signed build.** [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82) resolves it for the digest and the signature check, shown with throwaway certificates on Windows and macOS. The macOS release path is not shown: a Developer ID, the pinned Team ID, notarisation and Gatekeeper ([blocker 1, risk 8](#release-blockers-found-while-preparing-this-checklist)). The owner pins the signers before the first signed build ([owner action 2](#2-release-environment-reviewers-and-tag-rules)).
4. **Signing.** The owner supplies the material and creates the protected environment and tag rules. Windows also needs another way to sign ([blocker 2](#release-blockers-found-while-preparing-this-checklist)). The first signed build must then be verified.
5. **External beta.** There are no tester reports yet.
6. **Owner decisions:**
   - the brand assets;
   - whether pull requests need a human review, which #27 asks for;
   - the outdated section of the licensing decision;
   - GitHub Pages.
7. **The release itself:** set the version to 1.0.0, tag, approve the signing jobs, publish the release with its packages, and install from it as a user would ([Cut the release](#8-cut-the-release)).

## v1.0 definition of done

| # | Item | Status | Evidence | What remains |
| ---: | --- | --- | --- | --- |
| 1 | Public open-source GitHub repository | **Done** | Public since 2026-12-09. GitHub detects `LICENSE` as Apache-2.0; `LICENSE-DOCS` is CC BY 4.0. Optional provider decision: [#7](https://github.com/mbzuai-pai/ISD-Studio/issues/7), [licensing](licensing.md). | The brand assets statement ([owner action 5](#5-brand-assets)). |
| 2 | Documented model provider and capability interfaces | **Done** | [providers.md](providers.md) ([#33](https://github.com/mbzuai-pai/ISD-Studio/pull/33)), [local-interfaces.md](local-interfaces.md) | — |
| 3 | Validated integration of all four RiboLoop foundation models | **Final run** | [Validation report](validation/README.md): embeddings and the five workflows on all four checkpoints agree with upstream (Apple M4 Max, CPU and GPU, at `9cb6e6c`; CUDA re-run at `c60eca7`, [#57](https://github.com/mbzuai-pai/ISD-Studio/pull/57), [#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)) | Final run on the release commit |
| 4 | Automatic model and resource management | **Done** | On `main`: [model-resources.md](model-resources.md) ([#38](https://github.com/mbzuai-pai/ISD-Studio/pull/38)); the PyTorch build choice and hash-checked locks ([#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75), [pytorch-builds.md](pytorch-builds.md)), tested in CI by `tests/test_torch_build.py`; setup from the installed packages in every offline run; Studio's own CUDA setup on an NVIDIA GPU under Linux ([#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78), [CUDA setup record](validation/results/cuda-setup/setup.md)) | Not run: CUDA on Windows, drivers older than branch 570 ([pytorch-builds.md](pytorch-builds.md)) |
| 5 | Five validated biological prediction workflows | **Final run** | [Prediction workflows](validation/README.md#prediction-workflows): 4 checkpoints × 5 workflows; the 160M-Beta ncRNA head reproduces its 26 published test examples | Final run |
| 6 | Sequence-level and nucleotide-level embedding extraction | **Final run** | [Embeddings](validation/README.md#embeddings) (49 checks) | Final run |
| 7 | SAE Feature Explorer and concept library | **Final run** | Atlas on all 11 SAEs, attention and stages recomputed independently, 44 published example peaks reproduced ([Atlas](validation/README.md#atlas), [concept evidence](validation/README.md#concept-evidence-and-published-examples)); selected fit marked ([#65](https://github.com/mbzuai-pai/ISD-Studio/pull/65), D4) | Final run. D1 (BF16 results depend on the device) is accepted with labelling. |
| 8 | Custom classification and regression probe training | **Final run** | [#41](https://github.com/mbzuai-pai/ISD-Studio/pull/41); selection by validation loss ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), D6); [probes area](validation/README.md#probes-splits-metrics-and-reports) | Final run |
| 9 | Held-out scientific evaluation and reproducible reports | **Final run** | Comparisons and reports ([#45](https://github.com/mbzuai-pai/ISD-Studio/pull/45)); similarity split by aligned identity ([#64](https://github.com/mbzuai-pai/ISD-Studio/pull/64), D3); uncertainty reported only as far as the evidence goes ([#71](https://github.com/mbzuai-pai/ISD-Studio/pull/71), [#76](https://github.com/mbzuai-pai/ISD-Studio/pull/76), D2); [bench-probes.md](bench-probes.md) | Final run |
| 10 | Installable desktop application on supported platforms | **Done** (unsigned); **Open PR** (the check of a signed build); **Owner** (signed packages) | Every packaging run installs each package on a fresh hosted machine and tests it ([installed-app test](desktop-packaging.md#installed-app-test)); [rehearsal](#rehearsal-from-a-version-tag-to-installable-packages). In [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82), builds signed with throwaway certificates pass the digest check on Windows and macOS. Windows also passes the pinned-subject check. On macOS the Developer ID checks cannot pass without a Developer ID ([blocker 1](#release-blockers-found-while-preparing-this-checklist)). | Merge #82; the signing material and the pinned signers ([owner actions 1–2](#1-signing-material)); Windows signing (blocker 2); a Developer ID build that passes notarisation and Gatekeeper (risk 8) |
| 11 | Functional Python SDK, CLI and local REST API | **Done** | [#44](https://github.com/mbzuai-pai/ISD-Studio/pull/44), service secret [#72](https://github.com/mbzuai-pai/ISD-Studio/pull/72), request validation [#73](https://github.com/mbzuai-pai/ISD-Studio/pull/73); [interface agreement](validation/README.md#agreement-across-interfaces) | — |
| 12 | Working MCP server with permission controls | **Done** | [#46](https://github.com/mbzuai-pai/ISD-Studio/pull/46), [mcp.md](mcp.md), `tests/test_mcp_permissions.py`; MCP handshake with the installed package in every packaging run | — |
| 13 | Validated offline execution | **Done** | On `main` `ee6ff7f`, with the check fixed by [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80): [run 48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683), attempt 3, passed on all three systems. That is a cold setup of the provider, the SAE and the Atlas evidence; then, with networking isolated, a prediction (top class tRNA, 0.999995351, at most 6.6e-12 from the independent calculation) and an Atlas inspection, both compared with independent calculations ([offline validation](desktop-packaging.md#offline-validation)). Attempt 2 had stopped at Atlas setup on all three, because the Atlas data host did not answer ([blocker 7](#release-blockers-found-while-preparing-this-checklist)). The air-gapped CUDA install on Linux is in [#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78). | An offline run on the release commit. What a pass shows differs by system ([table](desktop-packaging.md#installed-app-test)); nobody has yet run it with the Wi-Fi switched off |
| 14 | Scientific correctness and hardware benchmark reports | **Final run** | [Validation report](validation/README.md), [discrepancies](validation/discrepancies.md), [benchmark](validation/results/benchmark.md), [CUDA benchmark](validation/results/cuda/benchmark.md) | Final run; D13 investigated ("investigate before release") |
| 15 | Public documentation and three example projects | **Done** (content); **Owner** (publication) | On `main`: the user guide and three self-checking examples ([#51](https://github.com/mbzuai-pai/ISD-Studio/pull/51)), checked in CI with a test double (workflow "Documentation"); desktop walkthroughs and the validation summary for users, [checks.md](../user/checks.md) ([#79](https://github.com/mbzuai-pai/ISD-Studio/pull/79)) | Enable GitHub Pages ([owner action 3](#3-github-pages)); rewrite the pre-release notes at the release |
| 16 | External beta testing and resolution of release blockers | **Not done** | Materials: [beta.md](../user/beta.md), [beta-triage.md](../user/beta-triage.md), the issue form. No report has been filed and the triage table is empty | [Owner action 4](#4-external-beta) |
| 17 | Published v1.0.0 release and installation packages | **Not done** | — | [Cut the release](#8-cut-the-release) |

## Acceptance criteria of #27

| Criterion | Status | Evidence | What remains |
| --- | --- | --- | --- |
| The final shipped packages include the licence texts, notices and covered-source information validated in #25, and respect the provider decision of #7 | **Done** (unsigned); **Open PR** (signed) | Every packaging run checks the installed notices, that `inventory.json` describes the installed service, and that no provider code, PyTorch, CUDA library or weight is installed ([#50](https://github.com/mbzuai-pai/ISD-Studio/pull/50)); [rehearsal](#rehearsal-from-a-version-tag-to-installable-packages). With [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82) the same check passes on builds signed with throwaway certificates ([blocker 1](#release-blockers-found-while-preparing-this-checklist)) | Merge #82; repeat the check on the signed packages attached to the release |
| Branch protection for `main`; verify that a pull request requires passing CI and human review | **Owner** | `main` requires the Python (3.11, 3.14), desktop frontend and distribution checks; force pushes and deletion are blocked; administrators included. Required approvals: **0**, the owner's decision | [Owner action 6](#6-human-review-of-pull-requests) |
| A maintainer reviews the release checklist, licensing decision and all open blockers | **Owner** | This page | Review, and record the approval on #27 |
| Publish the v1.0.0 tag, release notes and installable packages, and verify the public installation path | **Not done** | Draft notes: [CHANGELOG.md](../../CHANGELOG.md) | [Cut the release](#8-cut-the-release) |

The milestone's other P0 issues are still open: [#24](https://github.com/mbzuai-pai/ISD-Studio/issues/24) (validation; waits on the final run), [#25](https://github.com/mbzuai-pai/ISD-Studio/issues/25) (installers; its criteria were met for unsigned packages at #50's head, its offline check needs this pull request's fix, and it waits on the signed release candidate) and [#26](https://github.com/mbzuai-pai/ISD-Studio/issues/26) (documentation and beta; #79 has merged, the beta has not started). Close each with its evidence.

## Owner actions

Nothing below has been done; no environment, secret, rule or setting exists yet. The workflow creates none of them.

### 1. Signing material

**macOS** (needs an Apple Developer Program membership; only its Account Holder can create a Developer ID certificate):

1. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), create a **Developer ID Application** certificate from a certificate signing request made in Keychain Access, then install it.
2. In Keychain Access, export the certificate with its private key as a `.p12` with a password. `base64 -i developer-id.p12` gives `APPLE_CERTIFICATE`; the password is `APPLE_CERTIFICATE_PASSWORD`.
3. `security find-identity -v -p codesigning` prints the identity, `Developer ID Application: <name> (<team ID>)`. Store the full name (codesign also accepts a unique part or the SHA-1 hash): that is `APPLE_SIGNING_IDENTITY`.
4. In App Store Connect, **Users and Access → Integrations → App Store Connect API → Team Keys**, generate a key with the Developer role. Download the `.p8` (possible once). Its contents are `APPLE_API_KEY`, the key ID is `APPLE_API_KEY_ID` and the issuer ID shown above the list is `APPLE_API_ISSUER`.

**Windows:** since 1 June 2023 the [CA/Browser Forum code-signing requirements](https://cabforum.org/working-groups/code-signing/requirements/) have required a publicly trusted code-signing key to be created and kept in a hardware module, so it cannot be exported as a `.pfx`. These certificates are valid for at most 39 months, so every one issued before that date has now expired: no valid publicly trusted certificate can be a `.pfx`. The workflow's Windows step imports a `.pfx` (`WINDOWS_CERTIFICATE`), so it cannot sign a release as it stands ([blocker 2](#release-blockers-found-while-preparing-this-checklist)). The owner chooses one of these:

- **A cloud signing service**, such as Azure Artifact Signing (formerly Trusted Signing), DigiCert KeyLocker or SSL.com eSigner. The workflow then signs through Tauri's `bundle.windows.signCommand`, with the service's credentials as `release` environment secrets.
- **A hardware token on a self-hosted Windows runner.** A certificate whose key is on a token, and which appears in the runner's Windows certificate store, can sign through the existing `certificateThumbprint` configuration without a `.pfx`, provided the token's software lets signtool use the key without a PIN prompt.
  - A self-hosted runner on a public repository runs whatever a workflow sends it, including the workflow of a pull request from a fork, and GitHub advises against them for public repositories.
  - Use it only for release builds: a label no other job uses, the build job of the `release` environment on `v*` tags, and, where the organisation's plan allows, a runner group limited to this repository and this workflow.
  - Never let a pull-request workflow reach it.
- **Unsigned Windows installers for v1.0**, stated in the release notes.

None of these has been tried.

Keep every file and password out of the repository and out of chat. Enter them only as environment secrets (next section).

### 2. Release environment, reviewers and tag rules

Do these in this order, as [desktop-packaging.md](desktop-packaging.md#signing-and-notarisation) describes:

1. **Two tag rulesets.** In **Settings → Rules → Rulesets → New ruleset → New tag ruleset**, create each targeting tags that match `v*`, with enforcement **Active**. A bypass list holds roles, teams or apps, not individual people ([GitHub: granting bypass permissions](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository#granting-bypass-permissions-for-your-branch-or-tag-ruleset)).
   - **Creation:** the rule **Restrict creations**, with **Repository admin** on the bypass list (Always allow), or a team of the people who cut releases. Never leave this list empty: then nobody, the owner included, could push `v1.0.0`.
   - **No change:** the rules **Restrict updates** and **Restrict deletions**, with an empty bypass list.

   Together they mean that only administrators, or that team, can create a `v*` tag. Someone with write access therefore cannot start a release build. Nobody can move or delete a release tag without first disabling the second ruleset, a change the organisation's audit log records. A single ruleset with all three rules and the administrator role on its bypass list would let administrators move and delete release tags too.
2. **Settings → Environments → New environment** `release`:
   - **Deployment branches and tags**: **Selected branches and tags**, with the tag rule `v*`, plus `main` if manual signed runs from `main` are wanted;
   - **Required reviewers**, with **Prevent self-review** ticked and **Allow administrators to bypass configured protection rules** unticked.

   With one maintainer, prevent self-review means nobody can approve that maintainer's own release. Add a second reviewer, or leave it unticked knowingly.
3. Add the secrets from step 1 as **environment secrets** of `release`, never as repository or organisation secrets.
4. **Pin the signers by pull request, before the first signed build.**
   - Record the Apple Team ID, the 10 characters in parentheses in the identity name, in `packaging/signers.json` (`apple_team_id`).
   - Record the Windows certificate's subject, exactly as `Get-AuthenticodeSignature` reports it (`(Get-AuthenticodeSignature <file>).SignerCertificate.Subject`), in `windows_subject`.
   - A release build fails its installed-app test while either value for its system is empty. A certificate that is valid but not the pinned one fails too.

### 3. GitHub Pages

The workflow "Publish user guide" (`pages.yml`) does nothing until the settings below exist. After that it publishes when a release that is not a pre-release is published, or when it is run by hand. None of this has been exercised: the repository has never had a Pages site.

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.** The repository has no Pages site yet (the API answers 404).
2. **Settings → Secrets and variables → Actions → Variables → New repository variable**: `PAGES_ENABLED` = `true`. The repository has no variables yet.
3. **Settings → Environments → github-pages → Deployment branches and tags:** add the tag rule `v*`. GitHub creates this environment with step 1, and by default only the default branch may deploy to it. A publication started by a release runs on the release's tag, so without this rule the deploy job is refused. Alternatively, skip this step and publish by running the workflow by hand on `main` after each release.
4. Run **Actions → Publish user guide → Run workflow** on `main` (#79 has merged). Check `https://mbzuai-pai.github.io/ISD-Studio/` (the `site_url` in `mkdocs.yml`).

### 4. External beta

The [testing guide](../user/beta.md) covers installing from source and the three tutorials. Testers try the desktop app only if their invitation includes a build of it.

1. Invite testers by email or message, not in a public issue. The invitation names the commit or pre-release tag to test (`git checkout <version>`).
   - A `v*` pre-release tag also starts a release build ([Cut the release](#8-cut-the-release)), so prefer a commit until the environment and tag rules exist.
   - A pre-release version builds and installs, unsigned, on all three systems: the `1.0.0-rc.1` rehearsal ([What ran](#what-ran)).
   - The user guide is published only for releases that are not pre-releases.
2. Testers file the [beta report form](https://github.com/mbzuai-pai/ISD-Studio/issues/new?template=beta-report.yml). Reports are public, and the form says what to leave out.
3. A maintainer reproduces each finding and records it in the [triage record](../user/beta-triage.md), or in #26, with testers referred to by code (T01 …). The release goes ahead only when every blocker is fixed and verified on a later version.

### 5. Brand assets

`apps/desktop/src/assets/brand/README.md` asks for a decision before the app ships. The ISD marks (rings, favicon) and the "Draft" picture come from the private `mbzuai-pai/ISD-Design` repository, which has no licence file. The picture was made with an image model whose terms also need checking. The owner states that they may be distributed under the app's licence, or names their licence, and replaces the question in that README with the statement. If they may not be distributed, they must be replaced before the release.

### 6. Human review of pull requests

#27 asks that `main` require human review; the branch rule requires 0 approvals, by the owner's decision. GitHub never counts an author's approval of their own pull request, and the rule includes administrators. So requiring one approval while every pull request is opened from the owner's account would block every merge until a second person with write access reviews. Choose one:

- **Require review:** **Settings → Branches → `main` → Require a pull request before merging → Required approvals: 1**, with a second reviewer who has write access;
- **Keep 0 approvals:** change the #27 criterion to say so, with the reason, so the release does not claim review it does not have.

### 7. Licensing decision document

The section "Studio's own binary releases" in [licensing.md](licensing.md) still describes the M0 prototypes: mypy in the sidecars, and notices still to be attached. Since [#50](https://github.com/mbzuai-pai/ISD-Studio/pull/50), every package carries generated notices, covered source and an inventory, and the build refuses development modules ([desktop-packaging.md](desktop-packaging.md#licences-and-third-party-notices)). That section should point to them. It is a policy document, so the maintainer edits or approves the edit. The row "Stored model outputs in examples and validation results" also awaited the maintainer's confirmation when #51 merged.

### 8. Cut the release

1. **Version.** On a branch, run `python packaging/set_version.py 1.0.0`, then `uv lock --check` and `npm ci` in `apps/desktop`. Update the [places that state the version](#places-that-state-the-version), date the `CHANGELOG.md` entry and replace its "Installers" section. Merge after CI.
2. **Final checks** on that merge commit:
   - the final validation run ([Rerun the validation](validation/README.md#rerun-the-validation));
   - **Desktop packaging** run by hand with **offline** ticked;
   - **Documentation** green.
3. **Tag** the merge commit: `git tag -a v1.0.0 -m "ISD Studio 1.0.0" <commit>`, then `git push origin v1.0.0`. The tag starts **Desktop packaging**, which:
   - checks that the version equals the tag;
   - builds the three packages, signing macOS and Windows in the `release` environment after a reviewer approves;
   - runs the installed-app test on each.
4. **Release.** Packages exist only as artifacts of that run, kept for the repository's artifact retention period; nothing attaches them to a release ([blocker 3](#release-blockers-found-while-preparing-this-checklist)). Attach packages only from a tag run in which the version check and every **Build** and **Installed app** job passed, never from a failed or partial run. A job GitHub dropped for lack of a runner can be re-run (`gh run rerun <run-id> --failed`); a fix needs a new commit, version and tag, because the tag rules keep `v1.0.0` from moving. Download the packages, check them and create a draft:

   ```sh
   gh run download <run-id> --repo mbzuai-pai/ISD-Studio --pattern 'installer-*' --dir release-files
   cd release-files
   for f in installer-*/*; do mv "$f" "$(basename "$f" | tr ' ' '.')"; done
   shasum -a 256 *.deb *.dmg *.exe > SHA256SUMS
   gh release create v1.0.0 --repo mbzuai-pai/ISD-Studio --draft --verify-tag \
     --title "ISD Studio 1.0.0" --notes-file <notes> *.deb *.dmg *.exe SHA256SUMS
   ```

   GitHub replaces spaces in asset names with dots. The loop does the same first, so `SHA256SUMS` names the files as users download them: `ISD.Studio_1.0.0_amd64.deb`, `ISD.Studio_1.0.0_aarch64.dmg` and `ISD.Studio_1.0.0_x64-setup.exe`.

5. **Verify the public installation path** from the draft's files, as a user would, on each system. Then publish the release, which also publishes the user guide.

## Rehearsal: from a version tag to installable packages

### What a `v*` tag runs

A pushed `v*` tag runs **Desktop packaging** without path filters. Its jobs and what they do:

| Job | What it does |
| --- | --- |
| `rustfmt` | Checks the formatting of the native shell. |
| `version` | Checks that every manifest and lock file states the same version and, on a tag, the version the tag names. It has no environment, and every build waits for it, so a tag of another version fails before a reviewer is asked to approve anything. |
| `Build (<system>)` | Builds the package. On macOS and Windows it runs in the `release` environment, waiting for a reviewer, with the signing secrets. It restores and saves no cache. Ubuntu builds without an environment and is never signed. |
| `Installed app (<system>)` | Installs the package on a fresh machine and runs the [installed-app test](desktop-packaging.md#installed-app-test). |

`Offline workflows` runs only by hand. A manual run with **sign** ticked is the same build as a tag push. A manual run without it is the same build unsigned; this rehearsal used that.

### What ran

No tag, release, environment or secret was created. These manual runs had signing off:

| Run | Commit | Version | Result |
| --- | --- | --- | --- |
| [48398769332](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48398769332) | `main` `c049a59`, with **offline** ticked | 0.5.0-dev.0 | GitHub dropped the first macOS build for lack of a runner, which also skipped the offline job; the failed jobs were re-run. In the end all three built and passed the installed-app test. The offline job failed at setup on all three ([blocker 6](#release-blockers-found-while-preparing-this-checklist)). |
| [48400140757](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48400140757) | `c049a59` plus [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80)'s script and version check, with the version set to 1.0.0 by `set_version.py` (throwaway branch `release/m4-v1-rehearsal`, deleted afterwards) | 1.0.0 | All three built from the script's output with `npm ci`, `uv --locked` and `cargo --locked`. The version check printed `1.0.0` on each. All three passed the installed-app test. GitHub dropped the first macOS test for lack of a runner, and it passed on re-run. |
| [48404073423](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48404073423) | [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80) at `49df685`, which fixes the offline check, with **offline** ticked | 0.5.0-dev.0 | Everything passed on all three systems: build, installed-app test and offline validation. On each, the unconfigured window stayed up while the installed helper set up the provider, the SAE and the Atlas evidence. Then, with networking isolated, the window predicted the yeast tRNA example (top class tRNA, 0.999995351, at most 3.2e-12 from the independent calculation) and ran Atlas feature 296, and the exports matched the reference calculations. macOS repeated this under the packet capture, with no packet attributed. |
| [48413043618](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48413043618) | [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80) at `ce71637`, with the version set to 1.0.0-rc.1 by `set_version.py` (throwaway branch `release/m4-v1-rehearsal-rc`, deleted afterwards) | 1.0.0-rc.1 | The new version job printed `1.0.0-rc.1` before any build started. All three built and passed the installed-app test; no bundler refused the pre-release version. Packages: `ISD Studio_1.0.0-rc.1_amd64.deb` (28.55 MiB), `ISD Studio_1.0.0-rc.1_aarch64.dmg` (26.57 MiB), `ISD Studio_1.0.0-rc.1_x64-setup.exe` (24.99 MiB). |

The 1.0.0 run's packages, and what the installed-app test found in them (0.5.0-dev.0 differs only in the version in the file names):

| System | Artifact | Package | Size (bytes) | Installed (bytes) | Notices cover |
| --- | --- | --- | ---: | ---: | --- |
| Ubuntu 24.04 x86-64 | `installer-ubuntu-24.04` | `ISD Studio_1.0.0_amd64.deb` | 29,940,262 | 43,983,562 | 539 components |
| macOS 15 arm64 | `installer-macos-15` | `ISD Studio_1.0.0_aarch64.dmg` | 27,857,461 | 39,217,446 | 476 components |
| Windows x86-64 | `installer-windows-2025` | `ISD Studio_1.0.0_x64-setup.exe` | 26,212,589 | 37,884,902 | 486 components |

Each run also uploads `notices-<system>`, the notices folder on its own. Artifacts expire after the repository's retention period, so a release must attach the files ([Cut the release](#8-cut-the-release)).

**What the notices folder holds.** In the 1.0.0 DEB, `/usr/lib/ISD Studio/notices/` holds:

- `LICENSE` and `LICENSE-DOCS`;
- `THIRD-PARTY-NOTICES.txt` (1.2 MB);
- `inventory.json`: the target, the service's SHA-256 and the 539 components;
- `COPYRIGHT-library.html`, the Rust standard library's attribution;
- `covered-source/`, with the five MPL-2.0 crates: cssparser 0.38.0, cssparser-macros 0.7.1, dtoa-short 0.3.5, option-ext 0.2.0 and selectors 0.41.0.

`/usr/share/doc/isd-studio/` repeats the licences and the notices text. In every package the test checked that:

- the installed service's hash matches the one in `inventory.json`;
- every component is named in the notices text;
- no weights or provider modules are installed.

The MCP server answered over stdio with its three tools, and the isolation results matched [the table](desktop-packaging.md#installed-app-test): no attempt on Linux, works with the network denied plus no attempt observed by the packet capture on macOS, and no connection attempt by the listed programs on Windows.

### Installing an unsigned build

| System | What the user does |
| --- | --- |
| macOS 15 (Apple silicon) | Open the DMG and drag ISD Studio to Applications. On first launch macOS reports that it cannot check the app for malicious software. Choose **Done**, then **System Settings → Privacy & Security → Open Anyway**, and confirm. Control-click → Open no longer bypasses this in macOS 15. |
| Windows x86-64 | Run the setup program. SmartScreen shows **Windows protected your PC**: choose **More info → Run anyway**. It installs per user to `%LOCALAPPDATA%\ISD Studio` without an administrator prompt. It needs the WebView2 runtime, which Windows 11 includes. |
| Ubuntu 24.04 x86-64 | `sudo apt install ./ISD.Studio_1.0.0_amd64.deb`, which also installs WebKitGTK. |

The app then shows the setup command for the RiboLoop provider. That command needs [uv](https://docs.astral.sh/uv/) and an internet connection. Before it downloads anything, it asks for consent to the noncommercial terms, then whether to install the PyTorch build it chose.

### What changes when signing is on

- **macOS.** Before PyInstaller runs, the workflow imports the Developer ID into a temporary keychain:
  - PyInstaller signs every library embedded in the service with that identity.
  - Tauri signs the service and the app with the Developer ID and the hardened runtime, instead of ad hoc.
  - Tauri notarises the app with the App Store Connect key and staples the ticket.
  - The DMG opens without the Gatekeeper prompt.
- **Windows.** Tauri signs the executables, including the service, and the setup program, with a SHA-256 digest and a DigiCert timestamp. SmartScreen then shows the publisher. A new certificate may still prompt until it has built a reputation.
- **Both.** No dependency cache is used. After `tauri build`, a clean-up step removes the keychain, key file, configuration and certificates ([What runs beside the keys](desktop-packaging.md#what-runs-beside-the-keys)).
- **Ubuntu.** Nothing changes.

### Never exercised

- **A real signing identity has never run in this workflow:**
  - the import, signing and clean-up steps ran only with throwaway self-signed certificates, on temporary branches ([#74](https://github.com/mbzuai-pai/ISD-Studio/pull/74), [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82));
  - notarisation and stapling have never run;
  - the service has run under the hardened runtime only with a self-signed identity ([#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82)), where it needed no extra entitlement. A Developer ID build may differ: library validation then compares Team IDs;
  - nor Gatekeeper's distribution check of a signed build: the installed-app test of a signed build has run only with throwaway certificates, and a self-signed identity has no Team ID ([blocker 1](#release-blockers-found-while-preparing-this-checklist)).
- **The `release` environment's approval and tag rules**, because they do not exist yet.
- **A Windows client edition, Windows on Arm and Intel Macs.** They have never had a package installed.

## Release blockers found while preparing this checklist

1. **The installed-app test failed on a signed build.** [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82) resolves it for the digest and the signature check, shown with throwaway certificates. The macOS release path, with a Developer ID, notarisation and Gatekeeper, is not shown.
   - **The cause.** `collect_notices.py` recorded the SHA-256 of the frozen service before `tauri build`, and Tauri then signed that service again. Shown on Windows in [run 48400454540](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48400454540): the hash changed from `da6818c4…` to `3b3f85a4…`, and the test failed.
   - **The fix.**
     - `inventory.json` now records a digest that covers every byte except those signing writes (`service_digest.py`), and the installed-app test compares it. On Windows that is the Authenticode digest. On macOS it is the Mach-O up to its code signature, which must end the file.
     - The test also changes one byte near the start, in the middle and near the end of the covered range, and requires each copy to fail.
     - The signature is checked on its own against the signers pinned in `packaging/signers.json` (`check_signature.py`): the Apple Team ID and the Windows certificate's subject. Both are empty until the owner records them ([owner action 2](#2-release-environment-reviewers-and-tag-rules)), and a release build fails while they are empty.
     - [The service digest and the signature](desktop-packaging.md#the-service-digest-and-the-signature) describes both.
   - **Evidence.** These runs used a temporary copy of the workflow: certificates made in the job, no secret, no environment, branches deleted afterwards. The private keys never left the job. In the first two runs, the Windows artifact `signing-windows-2025` also held the throwaway certificate's public part (`throwaway.cer`), uploaded for the test machine to trust.
     - [Run 48418698142](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48418698142), at `f1efe76`.
     - On Windows, the service's SHA-256 changed when Tauri signed it (`6cb02557…` to `2df652d7…`). Its Authenticode digest did not (`a7115d59…`). The installed-app test passed: the setup program, shell, service and uninstaller were all validly signed by the throwaway certificate, which was trusted on the test machine only.
     - On macOS, the service signed by PyInstaller (5,981-byte signature with timestamp) and the copy Tauri re-signed (1,673 bytes, hardened runtime) differ in SHA-256 (`0c25fba2…`, `94d246a3…`). Their digest is the same (`ff64e8a2…`), and `codesign --remove-signature` gives byte-identical files.
     - The installed-app test passed on macOS too, including both launches under the hardened runtime. Gatekeeper's distribution check failed, as it must without a Developer ID and notarisation.
     - [Run 48421645683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48421645683), at `ef3fab0`, repeated this after a release build was required to pass Gatekeeper's check.
       - Windows passed again.
       - macOS passed the digest, signature and launch checks, then stopped where it should: "A release build needs a Developer ID signature (with a Team ID) and notarisation".
     - [Run 48431874677](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48431874677), at `3bf6805`, after the signers were pinned in the repository. In the temporary copy, `windows_subject` was the throwaway subject and `apple_team_id` was empty.
       - Windows: the digest and the signatures by the pinned subject passed, and so did every launch check. A second check pinning `CN=Someone Else` failed, as it must. That extra demonstration step ended with the failure's exit code, which is the only reason the job shows as failed.
       - macOS failed closed: with `apple_team_id` empty ("apple_team_id in signers.json is empty"), and with a Team ID pinned ("Team ID not set"), because a self-signed identity has none. The digest and launch checks passed. `spctl --assess` printed "rejected" (exit 3), and `stapler validate` exited 65. The step then stopped at the Gatekeeper requirement.
   - **Unsigned builds** pass the same test on all three systems and are reported as unsigned ([run 48421546890](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48421546890), #82's own check).
   - **Still unshown:** a passing macOS release path, which needs a Developer ID: the Team ID check, notarisation and Gatekeeper's distribution check ([risk 8](#release-blockers-found-while-preparing-this-checklist)). Also unshown: a certificate from a Windows signing service, and a Windows signature trusted by a stock machine.
2. **Windows signing needs a `.pfx`, and no valid publicly trusted certificate can be one.** Keys of certificates issued since 1 June 2023 must stay in hardware, and certificates issued before then (valid for at most 39 months) have expired. Implement `signCommand` for the service the owner chooses, sign on a self-hosted runner with a token, or ship Windows unsigned knowingly ([owner action 1](#1-signing-material)).
3. **Nothing publishes the packages.** A tag build leaves them as workflow artifacts. Attaching them to a release, with checksums, is the manual step in [Cut the release](#8-cut-the-release), unless a release job is added.
4. **The documentation promises signed installers.**
   - With #79 merged, the README, the guide's home page, the install guide, the desktop overview and the beta guide all describe the state on `main` correctly: before the first release, with no installer published.
   - What is still wrong: the install guide's "Desktop app" section and the desktop overview's "Get the app" say that the first release's macOS and Windows installers will be signed. Blockers 1 and 2 stand in the way of that promise.
   - At the release, all of these notes must describe the release as it ships ([version places](#places-that-state-the-version)).
5. **A tag of a different version would build mislabelled packages.** Fixed by [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80): the packaging workflow's `version` job runs `set_version.py --check`, with `--tag` on a tag build, before any build.
6. **The offline validation had failed since #75; fixed by [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80).**
   - Provider setup now asks two questions: consent to the licences, then whether to install the PyTorch build it chose.
   - `packaging/verify_offline.py` answered only the first and closed stdin, so setup stopped with `EOFError` on all three systems ([run 48398769332](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48398769332), attempt 2).
   - The offline job runs only when started by hand, so #75's checks never ran it. The check now answers both questions, as `verify_airgapped_setup.py` already did.
   - The fixed check passed on all three systems ([run 48404073423](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48404073423)). A user who pipes a single answer into setup gets the same traceback instead of a message; that is not a release blocker.

7. **Atlas setup depends on one host that was unreachable on 2026-12-10.** `--atlas-resources catalog` downloads the Atlas v2.1 data from `https://riboloop-sae-atlas.hf.space/data` (`atlas/library.py`).
   - In the offline run on `main` ([48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683), attempt 2), that download timed out on all three systems. The same address gave no answer within 60 seconds from another network at the time. About an hour later it answered, and attempt 3 passed.
   - The setup message says what to do: rerun, or use `--source-directory` with an acquired copy. But a user cannot set up Atlas while the host is down.
   - Not a defect in Studio. The owner may want to ask the publisher about the host's availability before the release, or name a second official source.

8. **Open risk: Gatekeeper's check on the hosted runner.** A macOS release build must pass `syspolicy_check distribution`. On the hosted runners it has printed "Internal Xprotect Error" for every build so far, unsigned ones included (for example [run 48421546890](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48421546890) and [48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683)). If a notarised Developer ID build gets the same error, the release build fails at that step.
   - The first signed `-rc` rehearsal settles this. Every macOS build already prints, for information, `spctl --assess --type execute -vv` and `xcrun stapler validate -v`.
   - If the rehearsal shows the error for a notarised build, switch the release requirement to those two:
     - `spctl --assess --type execute` must exit 0, which means Gatekeeper allows the app; 3 means policy denies it (spctl(8)).
     - `xcrun stapler validate` must exit 0: a valid ticket is stapled to the app (stapler(1)). Any non-zero code fails. The man page lists `EX_NOINPUT` for a missing ticket, but on the hosted runner an app that was never notarised gave 65 ([run 48431874677](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48431874677)).
   - Record the outputs of all three in the rehearsal.

## Places that state the version

`packaging/set_version.py` sets the eight values below, and `tests/test_version.py` fails when they disagree:

| File | Spelling |
| --- | --- |
| `pyproject.toml` (`[project]`) and `uv.lock` (the `isd-studio` entry) | PEP 440, `0.5.0.dev0` |
| `apps/desktop/package.json`, and `package-lock.json` (top level and the root package) | Semantic Versioning, `0.5.0-dev.0` |
| `apps/desktop/src-tauri/tauri.conf.json` | Semantic Versioning, `0.5.0-dev.0` |
| `apps/desktop/src-tauri/Cargo.toml` and `Cargo.lock` (the `isd-studio` entry) | Semantic Versioning, `0.5.0-dev.0` |

Every other place that states Studio's version, and what to do at the release:

| Place | What it says | At the release |
| --- | --- | --- |
| `README.md`, status note | "in development, before the first release", installers not published | Rewrite |
| `docs/user/index.md`, warning | "the development version … before its first release", installers not published | Rewrite |
| `docs/user/install.md`, note and "Desktop app"; `docs/user/desktop/index.md`, "Get the app" | No installer published yet; the first release's macOS and Windows installers will be signed | Rewrite, and state whether they are signed |
| `docs/user/beta.md` | The desktop app is described, but tested only if the invitation includes a build; testers check out the version named in the invitation | Revise for the next beta |
| `CHANGELOG.md` | "1.0.0 (draft, not released)" | Date it |
| Desktop sidebar | `v{__APP_VERSION__}`, from `package.json` through `vite.config.ts` | Follows the script |
| Installer file names | Tauri's `productName` and `version`, such as `ISD Studio_1.0.0_aarch64.dmg` | Follow the script |
| `apps/desktop/src/fixture/runtime.ts` | `isd_studio: "0.5.0.dev0"` (data for interface tests and screenshots) | Update with the screenshots |
| `docs/user/desktop/img/window.png` (from #79) | The sidebar's `v0.5.0-dev.0` | Regenerate after the version change, from `apps/desktop`: `npx playwright test --config scripts/docs/playwright.config.ts` |
| Comparison reports, `metrics.json` | `software.isd_studio`, from the installed package's metadata | Follows the script. The frozen service includes that metadata: PyInstaller collects it for the `metadata.version("isd-studio")` call, and the 1.0.0 rehearsal's DEB holds `isd_studio-1.0.0.dist-info` |
| Provider lock headers, `src/isd_studio/providers/locks/*.txt` | The uv version, date, RiboLoop revision and PyTorch version, not Studio's version | Nothing |
| Validation gate's environment line (`validation/results/results.md`) | The git commit (`studio: 9cb6e6c`), not the version | Nothing; the final run writes its own |
| `validation/results/benchmark.md`, `cuda/benchmark.md` and their JSON | `ISD Studio 0.5.0.dev0`: the version that was measured | Never edit; a new run writes its own |
| `bench-probes.md`, `v1.0-plan.md`, the Train tutorial | "Studio 0.5", "v0.5", "before version 1.0" as history | Nothing |

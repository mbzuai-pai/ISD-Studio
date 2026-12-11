# v1.0 release checklist

This page tracks [issue #27](https://github.com/mbzuai-pai/ISD-Studio/issues/27) (S22): every item of the [v1.0 definition of done](v1.0-plan.md#10-v10-definition-of-done) and every acceptance criterion of #27, with the evidence for each, what remains and who must act. A maintainer reviews it, the licensing decision and the open blockers before approving the release (#27).

**State on 2026-12-10: `main` once [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) has merged, at version `1.0.0`.** The release candidate pass is done: `v1.0.0-rc.1` was tagged on `e203f9d`, its tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851) passed, and it was published as a GitHub pre-release on 2026-12-10. On the same day the owner decided to release `1.0.0` without waiting for the beta's feedback window ("Tag v1.0.0 now"). [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) sets the version to `1.0.0`, makes the changelog entry final and rewrites the documentation for the released state; the `v1.0.0` tag and release do not exist yet. v1.0 is released on GitHub without code signing, by the decision recorded in `packaging/signers.json`. Update a row when its evidence lands; link the pull request, run or document, never a summary of it.

| Status | Meaning |
| --- | --- |
| **Done** | The evidence is on `main` or in a linked CI run. |
| **Final run** | Evidence exists for an earlier commit. The final validation run on the release commit must confirm it. |
| **Open PR** | The evidence is in an open pull request. |
| **Owner** | Waits on the repository owner; the action is named in [Owner actions](#owner-actions). |
| **Not done** | Nobody has done it yet. |

## What stands between `main` and v1.0.0

1. **The final validation run** is done: at `9e1ba56` (1.0.0-rc.1), on the Mac (CPU and Apple GPU) and on Linux (CPU and CUDA), no check failed, and D13 is fixed by [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83) ([final validation](validation/README.md#final-validation-at-100-rc1)). `main` with [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) differs from that commit only in version values, documentation, one test assertion and the demonstration data's version string ([released as 1.0.0](validation/README.md#released-as-100)).
   The manual offline packaging run passes on `main` again ([48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683), attempt 3; see row 13). It must pass once more, on the release commit. Because the tag run and the offline run both need the scarce macOS runner, the offline run may come after the tag run, but the draft is published only after it passes, unless the owner decides to publish without it. It has not run on the release commit yet.
2. **Documentation.** Done. [#84](https://github.com/mbzuai-pai/ISD-Studio/pull/84) describes the release's unsigned installers, how to check a download against `SHA256SUMS.txt` and how to open the app the first time on each system ([blocker 4](#release-blockers-found-while-preparing-this-checklist)); the release notes link that [Desktop app](../user/install.md#desktop-app) section. [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) dates the `1.0.0` changelog entry and removes its draft label and "Before release" note, so `release_files.py notes` accepts it, and rewrites the README, the guide and the testing pages for the released state. The first-launch steps on macOS and Windows have not been confirmed on a browser download: the guide's hidden notes wait for user reports.
3. **External beta.** Not done, by the owner's decision: no external beta took place. The owner chose on 2026-12-10 to release without waiting for the three-day feedback window, and no tester report had been received ([row 16](#v10-definition-of-done)).
4. **Owner decisions:**
   - the brand assets;
   - whether pull requests need a human review, which #27 asks for;
   - the outdated section of the licensing decision.
5. **The release itself, in two passes** ([Cut the release](#1-cut-the-release)). Each pass: set the version by pull request, tag a commit on `main` at that version, see the tag run pass, look at the draft it creates, publish it.
   - **First pass, `v1.0.0-rc.1`: done.** Version set by [#86](https://github.com/mbzuai-pai/ISD-Studio/pull/86); tag `v1.0.0-rc.1` on `e203f9d`; tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851): the version check, the three builds, the installed-app tests on Linux, macOS and Windows and the draft release all passed; published as a pre-release on 2026-12-10, and its files download without signing in. Two of its purposes were not met: nobody has opened its installers, downloaded with a browser, on a Mac or Windows computer by hand, and no external beta used it.
   - **Second pass, `v1.0.0`:** [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) sets the version. After it merges, tag the commit it adds to `main`, see the tag run pass and look at the draft. Run the offline packaging check on that commit, and publish the draft once it passes (item 1).

**No longer in the way of v1.0**, because it ships unsigned: the signing material, the `release` environment, the pinned signers, Windows signing ([blocker 2](#release-blockers-found-while-preparing-this-checklist)) and Gatekeeper's check on the hosted runner ([risk 8](#release-blockers-found-while-preparing-this-checklist)). Their instructions and evidence stay under [If you sign later](#if-you-sign-later) and in the blockers below. Tag rules and GitHub Pages are [optional](#optional-tag-rules-and-github-pages).

## v1.0 definition of done

| # | Item | Status | Evidence | What remains |
| ---: | --- | --- | --- | --- |
| 1 | Public open-source GitHub repository | **Done** | Public since 2026-12-09. GitHub detects `LICENSE` as Apache-2.0; `LICENSE-DOCS` is CC BY 4.0. Optional provider decision: [#7](https://github.com/mbzuai-pai/ISD-Studio/issues/7), [licensing](licensing.md). | The brand assets statement ([owner action 3](#3-brand-assets)). |
| 2 | Documented model provider and capability interfaces | **Done** | [providers.md](providers.md) ([#33](https://github.com/mbzuai-pai/ISD-Studio/pull/33)), [local-interfaces.md](local-interfaces.md) | — |
| 3 | Validated integration of all four RiboLoop foundation models | **Done** | [Validation report](validation/README.md): embeddings and the five workflows on all four checkpoints agree with upstream ([#57](https://github.com/mbzuai-pai/ISD-Studio/pull/57), [#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)); final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | — |
| 4 | Automatic model and resource management | **Done** | On `main`: [model-resources.md](model-resources.md) ([#38](https://github.com/mbzuai-pai/ISD-Studio/pull/38)); the PyTorch build choice and hash-checked locks ([#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75), [pytorch-builds.md](pytorch-builds.md)), tested in CI by `tests/test_torch_build.py`; setup from the installed packages in every offline run; Studio's own CUDA setup on an NVIDIA GPU under Linux ([#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78), [CUDA setup record](validation/results/cuda-setup/setup.md)) | Not run: CUDA on Windows, drivers older than branch 570 ([pytorch-builds.md](pytorch-builds.md)) |
| 5 | Five validated biological prediction workflows | **Done** | [Prediction workflows](validation/README.md#prediction-workflows): 4 checkpoints × 5 workflows; the 160M-Beta ncRNA head reproduces its 26 published test examples; final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | — |
| 6 | Sequence-level and nucleotide-level embedding extraction | **Done** | [Embeddings](validation/README.md#embeddings) (49 checks); final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | — |
| 7 | SAE Feature Explorer and concept library | **Done** | Atlas on all 11 SAEs, attention and stages recomputed independently, 44 published example peaks reproduced ([Atlas](validation/README.md#atlas), [concept evidence](validation/README.md#concept-evidence-and-published-examples)); selected fit marked ([#65](https://github.com/mbzuai-pai/ISD-Studio/pull/65), D4); final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | D1 (BF16 results depend on the device) is accepted with labelling. |
| 8 | Custom classification and regression probe training | **Done** | [#41](https://github.com/mbzuai-pai/ISD-Studio/pull/41); selection by validation loss ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), D6); [probes area](validation/README.md#probes-splits-metrics-and-reports); final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | — |
| 9 | Held-out scientific evaluation and reproducible reports | **Done** | Comparisons and reports ([#45](https://github.com/mbzuai-pai/ISD-Studio/pull/45)); similarity split by aligned identity ([#64](https://github.com/mbzuai-pai/ISD-Studio/pull/64), D3); uncertainty reported only as far as the evidence goes ([#71](https://github.com/mbzuai-pai/ISD-Studio/pull/71), [#76](https://github.com/mbzuai-pai/ISD-Studio/pull/76), D2); [bench-probes.md](bench-probes.md); final validation at `9e1ba56`, no check failed: [Mac ledger](validation/results/results.md), [Linux ledger](validation/results/cuda-final/results.md) | — |
| 10 | Installable desktop application on supported platforms | **Done** (unsigned) | Every packaging run installs each package on a fresh hosted machine and tests it ([installed-app test](desktop-packaging.md#installed-app-test)); [rehearsal](#rehearsal-from-a-version-tag-to-installable-packages). A `v*` tag builds an unsigned release by the decision in `packaging/signers.json` and drafts the GitHub release with the tested packages ([#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85), [The draft release](desktop-packaging.md#the-draft-release)). Signing is optional and switched off. Builds signed with throwaway certificates pass the same digest check ([#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82), [blocker 1](#release-blockers-found-while-preparing-this-checklist)). | — for v1.0. Signing, if wanted later: [If you sign later](#if-you-sign-later) |
| 11 | Functional Python SDK, CLI and local REST API | **Done** | [#44](https://github.com/mbzuai-pai/ISD-Studio/pull/44), service secret [#72](https://github.com/mbzuai-pai/ISD-Studio/pull/72), request validation [#73](https://github.com/mbzuai-pai/ISD-Studio/pull/73); [interface agreement](validation/README.md#agreement-across-interfaces) | — |
| 12 | Working MCP server with permission controls | **Done** | [#46](https://github.com/mbzuai-pai/ISD-Studio/pull/46), [mcp.md](mcp.md), `tests/test_mcp_permissions.py`; MCP handshake with the installed package in every packaging run | — |
| 13 | Validated offline execution | **Done** | On `main` `ee6ff7f`, with the check fixed by [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80): [run 48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683), attempt 3, passed on all three systems. That is a cold setup of the provider, the SAE and the Atlas evidence; then, with networking isolated, a prediction (top class tRNA, 0.999995351, at most 6.6e-12 from the independent calculation) and an Atlas inspection, both compared with independent calculations ([offline validation](desktop-packaging.md#offline-validation)). Attempt 2 had stopped at Atlas setup on all three, because the Atlas data host did not answer ([blocker 7](#release-blockers-found-while-preparing-this-checklist)). The air-gapped CUDA install on Linux is in [#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78). | An offline run on the release commit. It may run after the tag run, but the draft is published only after it passes, unless the owner decides to publish without it ([Cut the release](#1-cut-the-release), step 1). What a pass shows differs by system ([table](desktop-packaging.md#installed-app-test)); nobody has yet run it with the Wi-Fi switched off |
| 14 | Scientific correctness and hardware benchmark reports | **Done** | [Validation report](validation/README.md), [discrepancies](validation/discrepancies.md) (D13 identified and fixed by [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83)), [Mac benchmark](validation/results/benchmark.md) and [Linux and CUDA benchmark](validation/results/cuda-final/benchmark.md) from the final validation at `9e1ba56`, both not provisional | — |
| 15 | Public documentation and three example projects | **Done** (content); **Owner** (publication) | On `main`: the user guide and three self-checking examples ([#51](https://github.com/mbzuai-pai/ISD-Studio/pull/51)), checked in CI with a test double (workflow "Documentation"); desktop walkthroughs and the validation summary for users, [checks.md](../user/checks.md) ([#79](https://github.com/mbzuai-pai/ISD-Studio/pull/79)); the unsigned installers, how to check and open them ([#84](https://github.com/mbzuai-pai/ISD-Studio/pull/84)) | Optionally, publish the guide on GitHub Pages ([optional](#github-pages-optional)) |
| 16 | External beta testing and resolution of release blockers | **Not done** (owner's decision) | No external beta took place. On 2026-12-10 the owner decided to release 1.0.0 without waiting for the three-day feedback window ("Tag v1.0.0 now"); no tester report had been received, and the triage table is empty. The materials remain for reports on 1.0.0: the [testing guide](../user/beta.md), the [triage record](../user/beta-triage.md) and the issue form | None before 1.0.0. Reports on 1.0.0 are triaged for the next release ([owner action 2](#2-external-beta)) |
| 17 | Published v1.0.0 release and installation packages | **Owner** | A `v*` tag drafts the release once every build and installed-app test has passed: the three tested installers, `SHA256SUMS.txt` and notes from `CHANGELOG.md` ([#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85), [The draft release](desktop-packaging.md#the-draft-release)). Rehearsed with throwaway tags, then run for real: `v1.0.0-rc.1` on `e203f9d`, tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851), published as a pre-release on 2026-12-10 ([What ran](#what-ran)). [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) sets version `1.0.0` | [Cut the release](#1-cut-the-release) for `v1.0.0`: tag the commit that [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) adds to `main`, see the run pass, run the offline check on that commit, then publish the draft |

## Acceptance criteria of #27

| Criterion | Status | Evidence | What remains |
| --- | --- | --- | --- |
| The final shipped packages include the licence texts, notices and covered-source information validated in #25, and respect the provider decision of #7 | **Done** | Every packaging run checks the installed notices, that `inventory.json` describes the installed service, and that no provider code, PyTorch, CUDA library or weight is installed ([#50](https://github.com/mbzuai-pai/ISD-Studio/pull/50)); [rehearsal](#rehearsal-from-a-version-tag-to-installable-packages). The draft release attaches only the packages that passed that check in the same run, and checks the uploaded files against them ([#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85)). With [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82) the same check also passes on signed builds ([blocker 1](#release-blockers-found-while-preparing-this-checklist)) | The tag run of v1.0.0 |
| Branch protection for `main`; verify that a pull request requires passing CI and human review | **Owner** | `main` requires the Python (3.11, 3.14), desktop frontend and distribution checks; force pushes and deletion are blocked; administrators included. Required approvals: **0**, the owner's decision | [Owner action 4](#4-human-review-of-pull-requests) |
| A maintainer reviews the release checklist, licensing decision and all open blockers | **Owner** | This page | Review, and record the approval on #27 |
| Publish the v1.0.0 tag, release notes and installable packages, and verify the public installation path | **Owner** | The tag build drafts the release, with notes from [CHANGELOG.md](../../CHANGELOG.md) ([#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85)). Done for `v1.0.0-rc.1` (run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851), published as a pre-release; its files download without signing in) | [Cut the release](#1-cut-the-release), steps 2 to 5, for `v1.0.0` |

The milestone's other P0 issues: [#24](https://github.com/mbzuai-pai/ISD-Studio/issues/24) (validation) is closed. Still open: [#25](https://github.com/mbzuai-pai/ISD-Studio/issues/25) (installers; its criteria were met for unsigned packages at #50's head, its offline check passes again since #80, and it waits on the release) and [#26](https://github.com/mbzuai-pai/ISD-Studio/issues/26) (documentation and beta; the documentation has merged, and the external beta did not take place, by the owner's decision). Close each with its evidence.

## Owner actions

Apart from the release candidate pass of [Cut the release](#1-cut-the-release), nothing below has been done; no tag rule, environment, secret or setting exists yet, and the workflow creates none of them.

- **Needed for v1.0:** [Cut the release](#1-cut-the-release) for `v1.0.0` (the pass for `v1.0.0-rc.1` is done): push the tag, look at the draft, publish it. Also the decisions #27 asks for in sections 2 to 5.
- **Optional:** [tag rules and GitHub Pages](#optional-tag-rules-and-github-pages).
- **Not needed for v1.0:** [everything about signing](#if-you-sign-later), kept for later.

### 1. Cut the release

v1.0 is released on GitHub without code signing, by the decision recorded in `packaging/signers.json` (`"signed_release": false`, [the switch](desktop-packaging.md#signed-or-unsigned-the-switch)). It needs no certificate, environment or secret, and no reviewer approves a build.

The owner runs the same short procedure twice: first for the release candidate `1.0.0-rc.1`, then for `1.0.0`. The release candidate was for:

- **the first real run of the tag pipeline**: version check, builds, installed-app tests and the draft release, on a real `v*` tag. **Done:** `v1.0.0-rc.1` on `e203f9d`, tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851), every job passed;
- **a real first launch on macOS and Windows** of an installer downloaded with a browser, as users will get it: the Gatekeeper and SmartScreen steps of the [install guide](../user/install.md#desktop-app), which no hosted runner shows. **Not done:** nobody has opened a browser-downloaded installer on a Mac or Windows computer by hand. The install guide's steps follow Apple's and Microsoft's documentation, and its hidden notes wait for user reports;
- **the external beta** ([owner action 2](#2-external-beta)), whose testers install the published pre-release. **Not done**, by the owner's decision.

The first pass is done: the version was set by [#86](https://github.com/mbzuai-pai/ISD-Studio/pull/86), `v1.0.0-rc.1` was tagged on `e203f9d`, the tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851) passed, and the draft was published as a pre-release on 2026-12-10. On the same day the owner decided to release `1.0.0` without waiting for the feedback window. For the second pass, [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) sets the version (step 1).

Each pass, with `<version>` = `1.0.0-rc.1`, then `1.0.0`:

1. **Set the version by pull request.** On a branch, run `python packaging/set_version.py <version>`, then `uv lock --check` and `npm ci` in `apps/desktop`. Update the [places that state the version](#places-that-state-the-version). For `1.0.0`, also remove the "Before release" note and the draft label "(draft, not released)" from the `CHANGELOG.md` entry, and date it, keeping its heading beginning `## 1.0.0`. The release notes are taken from that entry, and the tag run refuses one still marked as a draft. Merge after CI. For `1.0.0`, the release commit also needs these checks:
   - the final validation run ([Rerun the validation](validation/README.md#rerun-the-validation)). For `1.0.0` it ran at `1.0.0-rc.1` (`9e1ba56`), and the release commit differs from it only in version values, documentation, one test assertion and the demonstration data's version string ([released as 1.0.0](validation/README.md#released-as-100));
   - **Documentation** green;
   - **Desktop packaging** run by hand on the release commit with **offline** ticked. Because the tag run and the offline run both need the scarce macOS runner, the offline run may come after the tag run, but the draft is published only after it passes, unless the owner decides to publish without it.
2. **Tag a commit on `main` at that version**, or approve the person who tags it. It can be the commit that set the version, or a later one that changes only documentation. For `v1.0.0-rc.1` it was a later one, which added the validation evidence. For `v1.0.0` it is the commit that [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) adds to `main`, which sets the version.
   - A later documentation-only commit is fine, because the tag run checks what decides the build: that the version in the tagged tree equals the tag, and that the commit is on `main`.
   - The validation evidence records the commit that was validated and the diff from it to the tagged commit.

   First check that the commit is on `main`: `git fetch origin main && git merge-base --is-ancestor <commit> origin/main && echo "on main"`. Then `git tag -a v<version> -m "ISD Studio <version>" <commit>` and `git push origin v<version>`. Push one tag at a time: GitHub starts no workflow for a push of more than three tags.
3. **The tag run must be green.** The tag starts **Desktop packaging**, which:
   - checks that the version equals the tag and states that this is an unsigned release;
   - before building anything, refuses a tag whose commit is not on `main`, and a `1.0.0` whose changelog entry is still marked as a draft;
   - builds the three packages and runs the installed-app test on each;
   - once every job has passed, creates a **draft** release for the tag with the three installers and `SHA256SUMS.txt`, unless the tag has been moved since the run started ([The draft release](desktop-packaging.md#the-draft-release)).

   If GitHub drops a job for lack of a runner, `gh run rerun <run-id> --failed` runs it again, and the draft release after it. Any other failure needs a fix, a new version and a new tag (`1.0.0-rc.2`): never move a release tag.
4. **Look at the draft** under **Releases**. Only people with write access see drafts.
   - It holds four files: `ISD.Studio_<version>_amd64.deb`, `ISD.Studio_<version>_aarch64.dmg`, `ISD.Studio_<version>_x64-setup.exe` and `SHA256SUMS.txt`.
   - The notes start with one line saying that the installers are not code-signed, with a link to the install guide's first-launch steps.
   - `1.0.0-rc.1` is marked as a pre-release. Its notes have a second line, "This is a release candidate. How to give feedback:", followed by the placeholder *to be filled in before publishing*. Replace the placeholder with the way to give feedback, such as the [beta report form](https://github.com/mbzuai-pai/ISD-Studio/issues/new?template=beta-report.yml). Its notes then link `CHANGELOG.md`, which has no entry for a release candidate.
   - `1.0.0` is not marked as a pre-release, has no feedback line, and carries the `CHANGELOG.md` entry for 1.0.0.
   - Edit the notes on the draft if needed.
5. **Publish** the draft.
   - For `1.0.0-rc.1`: download the installers from the published pre-release with a browser and open the app the first time on macOS and on Windows, following the install guide. Record what each system showed, then hand the pre-release to the beta testers. The feedback window runs until the beta's blockers are fixed ([owner action 2](#2-external-beta)); a fix needs `1.0.0-rc.2` and the same pass. At `v1.0.0-rc.1` the pre-release was published, but neither the first launch by hand nor the beta took place.
   - For `1.0.0`: publish only once the offline run on the release commit has passed (step 1), unless the owner decides to publish without it. That is the release. Publishing it also publishes the user guide, once GitHub Pages is set up ([optional](#github-pages-optional)); a pre-release does not.

### 2. External beta

**Not done before 1.0.0, by the owner's decision.** No external beta took place: on 2026-12-10 the owner chose to release `1.0.0` without waiting for the three-day feedback window, and no tester report had been received. The [testing guide](../user/beta.md) now asks anyone who tests 1.0.0 for a structured report: installing from source, the three tutorials and, optionally, the desktop app from the releases page. Reports go through the same form and [triage record](../user/beta-triage.md), and blockers are fixed in the next release. The steps below describe a beta for a later release.

The [testing guide](../user/beta.md) covers installing from source, the three tutorials and the desktop app.

1. Invite testers by email or message, not in a public issue. The invitation names the commit or pre-release tag to test (`git checkout <version>`).
   - The release candidate `v1.0.0-rc.1` builds and tests the packages and drafts a pre-release ([Cut the release](#1-cut-the-release)). Publishing that pre-release gives testers the installers, unsigned, with `SHA256SUMS.txt`, and its notes say how to give feedback.
   - A pre-release version builds and installs, unsigned, on all three systems, and drafts a pre-release: the `1.0.0-rc.1` rehearsals ([What ran](#what-ran)).
   - The user guide is published only for releases that are not pre-releases.
2. Testers file the [beta report form](https://github.com/mbzuai-pai/ISD-Studio/issues/new?template=beta-report.yml). Reports are public, and the form says what to leave out.
3. A maintainer reproduces each finding and records it in the [triage record](../user/beta-triage.md), or in #26, with testers referred to by code (T01 …). The release goes ahead only when every blocker is fixed and verified on a later version.

### 3. Brand assets

`apps/desktop/src/assets/brand/README.md` asks for a decision before the app ships. The ISD marks (rings, favicon) and the "Draft" picture come from the private `mbzuai-pai/ISD-Design` repository, which has no licence file. The picture was made with an image model whose terms also need checking. The owner states that they may be distributed under the app's licence, or names their licence, and replaces the question in that README with the statement. If they may not be distributed, they must be replaced before the release.

### 4. Human review of pull requests

#27 asks that `main` require human review; the branch rule requires 0 approvals, by the owner's decision. GitHub never counts an author's approval of their own pull request, and the rule includes administrators. So requiring one approval while every pull request is opened from the owner's account would block every merge until a second person with write access reviews. Choose one:

- **Require review:** **Settings → Branches → `main` → Require a pull request before merging → Required approvals: 1**, with a second reviewer who has write access;
- **Keep 0 approvals:** change the #27 criterion to say so, with the reason, so the release does not claim review it does not have.

### 5. Licensing decision document

The section "Studio's own binary releases" in [licensing.md](licensing.md) still describes the M0 prototypes: mypy in the sidecars, and notices still to be attached. Since [#50](https://github.com/mbzuai-pai/ISD-Studio/pull/50), every package carries generated notices, covered source and an inventory, and the build refuses development modules ([desktop-packaging.md](desktop-packaging.md#licences-and-third-party-notices)). That section should point to them. It is a policy document, so the maintainer edits or approves the edit. The row "Stored model outputs in examples and validation results" also awaited the maintainer's confirmation when #51 merged.

### Optional: tag rules and GitHub Pages

Neither is needed for v1.0.

#### Protect the release tags (optional)

Without tag rules, anyone with write access can push a `v*` tag, which builds the packages and drafts a release; publishing a draft also needs write access. The rules below keep tag creation to administrators and keep release tags from moving. They become necessary if signing is switched on, because the `release` environment admits any `v*` tag.

Create two tag rulesets in **Settings → Rules → Rulesets → New ruleset → New tag ruleset**, each targeting tags that match `v*`, with enforcement **Active**. A bypass list holds roles, teams or apps, not individual people ([GitHub: granting bypass permissions](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository#granting-bypass-permissions-for-your-branch-or-tag-ruleset)).

- **Creation:** the rule **Restrict creations**, with **Repository admin** on the bypass list (Always allow), or a team of the people who cut releases. Never leave this list empty: then nobody, the owner included, could push `v1.0.0`.
- **No change:** the rules **Restrict updates** and **Restrict deletions**, with an empty bypass list.

Together they mean that only administrators, or that team, can create a `v*` tag. Someone with write access therefore cannot start a release build or create its draft release. Nobody can move or delete a release tag without first disabling the second ruleset, a change the organisation's audit log records. A single ruleset with all three rules and the administrator role on its bypass list would let administrators move and delete release tags too.

#### GitHub Pages (optional)

Without Pages, the guide is read on GitHub, where the release notes link it. The workflow "Publish user guide" (`pages.yml`) does nothing until the settings below exist. After that it publishes when a release that is not a pre-release is published, or when it is run by hand. None of this has been exercised: the repository has never had a Pages site.

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.** The repository has no Pages site yet (the API answers 404).
2. **Settings → Secrets and variables → Actions → Variables → New repository variable**: `PAGES_ENABLED` = `true`. The repository has no variables yet.
3. **Settings → Environments → github-pages → Deployment branches and tags:** add the tag rule `v*`. GitHub creates this environment with step 1, and by default only the default branch may deploy to it. A publication started by a release runs on the release's tag, so without this rule the deploy job is refused. Alternatively, skip this step and publish by running the workflow by hand on `main` after each release.
4. Run **Actions → Publish user guide → Run workflow** on `main` (#79 has merged). Check `https://mbzuai-pai.github.io/ISD-Studio/` (the `site_url` in `mkdocs.yml`).

### If you sign later

Not needed for v1.0. Signing stays in the workflow, switched off by `"signed_release": false` in `packaging/signers.json`; these steps switch it on without changing the workflow. Until then, [blocker 2](#release-blockers-found-while-preparing-this-checklist) and [risk 8](#release-blockers-found-while-preparing-this-checklist) do not apply.

#### Signing material

**macOS** (needs an Apple Developer Program membership; only its Account Holder can create a Developer ID certificate):

1. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), create a **Developer ID Application** certificate from a certificate signing request made in Keychain Access, then install it.
2. In Keychain Access, export the certificate with its private key as a `.p12` with a password. `base64 -i developer-id.p12` gives `APPLE_CERTIFICATE`; the password is `APPLE_CERTIFICATE_PASSWORD`.
3. `security find-identity -v -p codesigning` prints the identity, `Developer ID Application: <name> (<team ID>)`. Store the full name (codesign also accepts a unique part or the SHA-1 hash): that is `APPLE_SIGNING_IDENTITY`.
4. In App Store Connect, **Users and Access → Integrations → App Store Connect API → Team Keys**, generate a key with the Developer role. Download the `.p8` (possible once). Its contents are `APPLE_API_KEY`, the key ID is `APPLE_API_KEY_ID` and the issuer ID shown above the list is `APPLE_API_ISSUER`.

**Windows:** since 1 June 2023 the [CA/Browser Forum code-signing requirements](https://cabforum.org/working-groups/code-signing/requirements/) have required a publicly trusted code-signing key to be created and kept in a hardware module, so it cannot be exported as a `.pfx`. These certificates are valid for at most 39 months, so every one issued before that date has now expired: no valid publicly trusted certificate can be a `.pfx`. The workflow's Windows step imports a `.pfx` (`WINDOWS_CERTIFICATE`), so it cannot sign a release as it stands ([blocker 2](#release-blockers-found-while-preparing-this-checklist)). The owner chooses one of these:

- **A cloud signing service**, such as Azure Artifact Signing (formerly Trusted Signing), DigiCert KeyLocker or SSL.com eSigner. The workflow then signs through Tauri's `bundle.windows.signCommand`, with the service's credentials as `release` environment secrets.
- **A hardware token on a self-hosted Windows runner.** A certificate whose key is on a token, and which appears in the runner's Windows certificate store, can sign through the existing `certificateThumbprint` configuration without a `.pfx`, provided the token's software lets signtool use the key without a PIN prompt.
  - A self-hosted runner on a public repository runs whatever a workflow sends it, including the workflow of a pull request from a fork, and GitHub advises against them for public repositories.
  - Use it only for signed builds: a label no other job uses, the build job of the `release` environment on `v*` tags, and, where the organisation's plan allows, a runner group limited to this repository and this workflow.
  - Never let a pull-request workflow reach it.
- **Unsigned Windows installers**, as v1.0 ships, stated in the release notes.

None of these has been tried.

Keep every file and password out of the repository and out of chat. Enter them only as environment secrets ([next section](#release-environment-reviewers-and-pinned-signers)).

#### Release environment, reviewers and pinned signers

Do these in this order, as [desktop-packaging.md](desktop-packaging.md#signing-and-notarisation) describes, after [protecting the release tags](#protect-the-release-tags-optional):

1. **Settings → Environments → New environment** `release`:
   - **Deployment branches and tags**: **Selected branches and tags**, with the tag rule `v*`, plus `main` if manual signed runs from `main` are wanted;
   - **Required reviewers**, with **Prevent self-review** ticked and **Allow administrators to bypass configured protection rules** unticked.

   With one maintainer, prevent self-review means nobody can approve that maintainer's own release. Add a second reviewer, or leave it unticked knowingly.
2. Add the secrets from [Signing material](#signing-material) as **environment secrets** of `release`, never as repository or organisation secrets.
3. **Pin the signers by pull request, before the first signed build.**
   - Record the Apple Team ID, the 10 characters in parentheses in the identity name, in `packaging/signers.json` (`apple_team_id`).
   - Record the Windows certificate's subject, exactly as `Get-AuthenticodeSignature` reports it (`(Get-AuthenticodeSignature <file>).SignerCertificate.Subject`), in `windows_subject`.
   - A signed build fails its installed-app test while either value for its system is empty. A certificate that is valid but not the pinned one fails too.
4. **Rehearse**: run **Desktop packaging** by hand on `main` with **sign** ticked. That run is signed whatever the switch says, and creates no release. It needs `main` among the environment's deployment branches (step 1). Settle [risk 8](#release-blockers-found-while-preparing-this-checklist) with it.
5. **Switch signing on** by pull request: `"signed_release": true` in `packaging/signers.json`. From then on a `v*` tag builds in the `release` environment, waits for a reviewer and must carry the pinned signers ([the switch](desktop-packaging.md#signed-or-unsigned-the-switch)).

## Rehearsal: from a version tag to installable packages

### What a `v*` tag runs

A pushed `v*` tag runs **Desktop packaging** without path filters. With `"signed_release": false` in `packaging/signers.json`, as on `main`, its jobs and what they do:

| Job | What it does |
| --- | --- |
| `rustfmt` | Checks the formatting of the native shell. |
| `version` | Checks that every manifest and lock file states the same version and, on a tag, the version the tag names. It has no environment, and every build waits for it, so a tag of another version fails before anything is built. It then decides what the run builds (`packaging/release_mode.py`) and states it: here, an unsigned release. On a release tag it also requires the commit to be on `main` and the release notes to be ready (no `1.0.0` entry still marked as a draft). |
| `Build (<system>)` | Builds the package, unsigned and without an environment. With the switch on, macOS and Windows would instead build in the `release` environment, waiting for a reviewer, with the signing secrets and no cache. |
| `Installed app (<system>)` | Installs the package on a fresh machine and runs the [installed-app test](desktop-packaging.md#installed-app-test), with the unsigned rules. Its output states that the release is unsigned by the decision in `signers.json`. |
| `Draft release` | Once every job above has passed, and only if the tag still points to the commit the run built, creates the draft GitHub release with the three installers and `SHA256SUMS.txt`, then checks the uploaded files ([The draft release](desktop-packaging.md#the-draft-release)). One draft job runs at a time per tag. It never publishes. |

`Offline workflows` runs only by hand. A manual run without **sign** is the same build as a tag push, without the draft release; the first four rehearsals below used that. A manual run with **sign** ticked is a signed build whatever the switch says.

### What ran

Before `v1.0.0-rc.1`, no `v*` tag or published release existed; no environment or secret was ever created. Every run had signing off. The first four were manual runs; the rehearsals after them used throwaway tags, and the last row is the first real tag run:

| Run | Commit | Version | Result |
| --- | --- | --- | --- |
| [48398769332](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48398769332) | `main` `c049a59`, with **offline** ticked | 0.5.0-dev.0 | GitHub dropped the first macOS build for lack of a runner, which also skipped the offline job; the failed jobs were re-run. In the end all three built and passed the installed-app test. The offline job failed at setup on all three ([blocker 6](#release-blockers-found-while-preparing-this-checklist)). |
| [48400140757](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48400140757) | `c049a59` plus [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80)'s script and version check, with the version set to 1.0.0 by `set_version.py` (throwaway branch `release/m4-v1-rehearsal`, deleted afterwards) | 1.0.0 | All three built from the script's output with `npm ci`, `uv --locked` and `cargo --locked`. The version check printed `1.0.0` on each. All three passed the installed-app test. GitHub dropped the first macOS test for lack of a runner, and it passed on re-run. |
| [48404073423](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48404073423) | [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80) at `49df685`, which fixes the offline check, with **offline** ticked | 0.5.0-dev.0 | Everything passed on all three systems: build, installed-app test and offline validation. On each, the unconfigured window stayed up while the installed helper set up the provider, the SAE and the Atlas evidence. Then, with networking isolated, the window predicted the yeast tRNA example (top class tRNA, 0.999995351, at most 3.2e-12 from the independent calculation) and ran Atlas feature 296, and the exports matched the reference calculations. macOS repeated this under the packet capture, with no packet attributed. |
| [48413043618](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48413043618) | [#80](https://github.com/mbzuai-pai/ISD-Studio/pull/80) at `ce71637`, with the version set to 1.0.0-rc.1 by `set_version.py` (throwaway branch `release/m4-v1-rehearsal-rc`, deleted afterwards) | 1.0.0-rc.1 | The new version job printed `1.0.0-rc.1` before any build started. All three built and passed the installed-app test; no bundler refused the pre-release version. Packages: `ISD Studio_1.0.0-rc.1_amd64.deb` (28.55 MiB), `ISD Studio_1.0.0-rc.1_aarch64.dmg` (26.57 MiB), `ISD Studio_1.0.0-rc.1_x64-setup.exe` (24.99 MiB). |
| [48469087060](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48469087060) | [#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85) at `9d5734a`, with the version set to 1.0.0, in a copy of the workflow that treats tags named `rehearsal-v*` as release tags. Throwaway branch `release/m4-unsigned-rehearsal`, tag `rehearsal-v1.0.0`; the draft, the tag and the branch were deleted afterwards | 1.0.0 | The version job stated "Unsigned release: rehearsal-v1.0.0 is built and tested unsigned, because packaging/signers.json records signed_release: false". No job requested an environment. All three built and passed the installed-app test under the unsigned rules, and each printed "unsigned release: signers.json records signed_release: false". **Draft release** then created a draft, not a pre-release. It held `ISD.Studio_1.0.0_amd64.deb` (29,941,404 bytes), `ISD.Studio_1.0.0_aarch64.dmg` (27,857,868) and `ISD.Studio_1.0.0_x64-setup.exe` (26,209,796), plus `SHA256SUMS.txt`. Its notes were the unsigned line, then the 1.0.0 entry of `CHANGELOG.md`, with every relative link made absolute. The job read the draft back: the names, the sizes and GitHub's SHA-256 of each file matched. The artifacts it attached had the same SHA-256 as those the three installed-app jobs had tested. Downloaded from the draft, `SHA256SUMS.txt` lists the dotted names, and its hashes equal GitHub's SHA-256 of the three installers. |
| [48469087681](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48469087681) | The same at version 1.0.0-rc.1, tag `rehearsal-v1.0.0-rc.1` | 1.0.0-rc.1 | The same, with a draft marked as a pre-release, the files named `ISD.Studio_1.0.0-rc.1_…`, and notes that link `CHANGELOG.md`, which has no entry for 1.0.0-rc.1. All four files were downloaded from the draft, and `shasum -a 256 -c SHA256SUMS.txt` passed for the three installers. Attempt 2 re-ran only **Draft release** while that draft existed, and the job failed as it must: "A release for rehearsal-v1.0.0-rc.1 already exists and is not replaced". |
| [48473257882](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48473257882) | #85 at `b5c431e`, which adds the feedback line, at version 1.0.0-rc.2, tag `rehearsal-v1.0.0-rc.2` (throwaway branch `release/m4-unsigned-rehearsal-2`; deleted afterwards like the others) | 1.0.0-rc.2 | Every job passed. The draft was a pre-release, and its notes read: the unsigned line; "This is a release candidate. How to give feedback:" with the placeholder *to be filled in before publishing*; then the link to `CHANGELOG.md`. Its files and `SHA256SUMS.txt` matched as in the runs above. |
| [48479565124](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48479565124) | #85 at `a6af9a9`, which adds the checks of a release tag, at version 1.0.0-rc.3, with an annotated tag `rehearsal-v1.0.0-rc.3`. The throwaway branch `m4-unsigned-rehearsal-3` stood in for `main` in the copy's check; it was deleted afterwards, with every tag below | 1.0.0-rc.3 | Every job passed, `rustfmt` included, before **Draft release** started. The `version` job found the commit on the branch, and the notes ready. Before and after creating the draft, the draft job found that the tag still pointed to the commit it built, read through the annotated tag. The draft was a pre-release. Its notes read: the unsigned line, the feedback line, then "The notes below are the draft entry for 1.0.0 in CHANGELOG.md, as it stands at this tag", followed by that entry. `SHA256SUMS.txt` equals GitHub's SHA-256 of the three installers. |
| [48479543863](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48479543863) | Tag `rehearsal-v1.0.0` on a commit of that branch with version 1.0.0 and `CHANGELOG.md` as on `main` | 1.0.0 | The `version` job refused the run before any build: "The CHANGELOG.md entry for 1.0.0 is still marked as a draft: remove "(draft, not released)" from its heading and the "Before release" note by pull request before tagging rehearsal-v1.0.0." |
| [48479608760](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48479608760) | Tag `rehearsal-v1.0.0-rc.5` on a commit that is not on that branch | 1.0.0-rc.5 | The `version` job refused the run before any build: the commit "is not on m4-unsigned-rehearsal-3". |
| [48479587175](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48479587175) | Tag `rehearsal-v1.0.0-rc.4`, moved to another commit while the builds ran | 1.0.0-rc.4 | No draft. `actions/checkout` refused first: every job that checked out after the move failed with "The ref 'refs/tags/rehearsal-v1.0.0-rc.4' does not point to the expected commit", so the installed-app jobs failed and **Draft release** was skipped. The draft job's own check covers a move after its checkout; its refusal is unit-tested. |
| [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851) | The real tag `v1.0.0-rc.1` on `main` at `e203f9d`, with the workflow as on `main` | 1.0.0-rc.1 | Every job passed: `version`, `rustfmt`, the three builds, the installed-app tests on Ubuntu, macOS and Windows, and **Draft release**. The draft was published as a pre-release on 2026-12-10, with `ISD.Studio_1.0.0-rc.1_aarch64.dmg` (27,860,204 bytes), `ISD.Studio_1.0.0-rc.1_amd64.deb` (29,941,914), `ISD.Studio_1.0.0-rc.1_x64-setup.exe` (26,209,510) and `SHA256SUMS.txt`. Its files download from the public release page without signing in. |

The 1.0.0 run's packages, and what the installed-app test found in them (0.5.0-dev.0 differs only in the version in the file names):

| System | Artifact | Package | Size (bytes) | Installed (bytes) | Notices cover |
| --- | --- | --- | ---: | ---: | --- |
| Ubuntu 24.04 x86-64 | `installer-ubuntu-24.04` | `ISD Studio_1.0.0_amd64.deb` | 29,940,262 | 43,983,562 | 539 components |
| macOS 15 arm64 | `installer-macos-15` | `ISD Studio_1.0.0_aarch64.dmg` | 27,857,461 | 39,217,446 | 476 components |
| Windows x86-64 | `installer-windows-2025` | `ISD Studio_1.0.0_x64-setup.exe` | 26,212,589 | 37,884,902 | 486 components |

Each run also uploads `notices-<system>`, the notices folder on its own. Artifacts expire after the repository's retention period; the draft release keeps the installers, each of which carries its notices ([Cut the release](#1-cut-the-release)).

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
| macOS 15 (Apple silicon) | Open the DMG and drag ISD Studio to Applications. The app copied from a downloaded DMG keeps the quarantine attribute, and Gatekeeper rejects it because it is not notarised (the rehearsals' information step, [What ran](#what-ran)). macOS therefore does not open it the first time; the user allows it in **System Settings → Privacy & Security → Open Anyway**, as the [install guide](../user/install.md#desktop-app) describes. Control-click → Open no longer bypasses this in macOS 15. |
| Windows x86-64 | Run the setup program. SmartScreen shows **Windows protected your PC**: choose **More info → Run anyway**. It installs per user to `%LOCALAPPDATA%\ISD Studio` without an administrator prompt. It needs the WebView2 runtime, which Windows 11 includes. |
| Ubuntu 24.04 x86-64 | `sudo apt install ./ISD.Studio_1.0.0_amd64.deb`, which also installs WebKitGTK. |

The app then shows the setup command for the RiboLoop provider. That command needs [uv](https://docs.astral.sh/uv/) and an internet connection. Before it downloads anything, it asks for consent to the noncommercial terms, then whether to install the PyTorch build it chose.

### What changes if signing is switched on

- **macOS.** Before PyInstaller runs, the workflow imports the Developer ID into a temporary keychain:
  - PyInstaller signs every library embedded in the service with that identity.
  - Tauri signs the service and the app with the Developer ID and the hardened runtime, instead of ad hoc.
  - Tauri notarises the app with the App Store Connect key and staples the ticket.
  - The DMG opens without the Gatekeeper prompt.
- **Windows.** Tauri signs the executables, including the service, and the setup program, with a SHA-256 digest and a DigiCert timestamp. SmartScreen then shows the publisher. A new certificate may still prompt until it has built a reputation.
- **Both.** No dependency cache is used. After `tauri build`, a clean-up step removes the keychain, key file, configuration and certificates ([What runs beside the keys](desktop-packaging.md#what-runs-beside-the-keys)).
- **Ubuntu.** Nothing changes.

### Never exercised

- **A published release that is not a pre-release**, and the publication of the user guide that it starts once GitHub Pages is set up ([optional](#github-pages-optional)): the first will be `v1.0.0`.
- **A browser download opened by hand on macOS or Windows.** Nobody has yet opened a browser-downloaded installer on a Mac or Windows computer by hand, so the install guide's first-launch steps are not confirmed.
- **A real signing identity has never run in this workflow:**
  - the import, signing and clean-up steps ran only with throwaway self-signed certificates, on temporary branches ([#74](https://github.com/mbzuai-pai/ISD-Studio/pull/74), [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82));
  - notarisation and stapling have never run;
  - the service has run under the hardened runtime only with a self-signed identity ([#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82)), where it needed no extra entitlement. A Developer ID build may differ: library validation then compares Team IDs;
  - nor Gatekeeper's distribution check of a signed build: the installed-app test of a signed build has run only with throwaway certificates, and a self-signed identity has no Team ID ([blocker 1](#release-blockers-found-while-preparing-this-checklist)).
- **The `release` environment's approval and tag rules**, because they do not exist yet.
- **A Windows client edition, Windows on Arm and Intel Macs.** They have never had a package installed.

Now exercised, by `v1.0.0-rc.1` (tag run [48515586851](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48515586851)): a real `v*` tag run with the workflow on `main`, a published pre-release, and its public download links, which work without signing in.

## Release blockers found while preparing this checklist

1. **The installed-app test failed on a signed build.** Not in the way of v1.0, which is unsigned: unsigned builds always passed. [#82](https://github.com/mbzuai-pai/ISD-Studio/pull/82) resolves it for signing later, for the digest and the signature check, shown with throwaway certificates. The macOS release path, with a Developer ID, notarisation and Gatekeeper, is not shown.
   - **The cause.** `collect_notices.py` recorded the SHA-256 of the frozen service before `tauri build`, and Tauri then signed that service again. Shown on Windows in [run 48400454540](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48400454540): the hash changed from `da6818c4…` to `3b3f85a4…`, and the test failed.
   - **The fix.**
     - `inventory.json` now records a digest that covers every byte except those signing writes (`service_digest.py`), and the installed-app test compares it. On Windows that is the Authenticode digest. On macOS it is the Mach-O up to its code signature, which must end the file.
     - The test also changes one byte near the start, in the middle and near the end of the covered range, and requires each copy to fail.
     - The signature is checked on its own against the signers pinned in `packaging/signers.json` (`check_signature.py`): the Apple Team ID and the Windows certificate's subject. Both are empty until the owner records them ([If you sign later](#release-environment-reviewers-and-pinned-signers)), and a signed build fails while they are empty.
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
2. **Windows signing needs a `.pfx`, and no valid publicly trusted certificate can be one.** Not in the way of v1.0, which ships Windows unsigned by the decision in `packaging/signers.json`; it stands again before signing is switched on. Keys of certificates issued since 1 June 2023 must stay in hardware, and certificates issued before then (valid for at most 39 months) have expired. Implement `signCommand` for the service the owner chooses, or sign on a self-hosted runner with a token ([Signing material](#signing-material)).
3. **Nothing published the packages.** Resolved by [#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85). A tag build used to leave them as workflow artifacts only. Now the job **Draft release** attaches the tested installers and `SHA256SUMS.txt` to a draft release for the tag, and the owner publishes it ([Cut the release](#1-cut-the-release)). Rehearsed with throwaway tags ([What ran](#what-ran)).
4. **The documentation promised signed installers.** Resolved by [#84](https://github.com/mbzuai-pai/ISD-Studio/pull/84).
   - The install guide's "Desktop app" section and the desktop overview's "Get the app" had said that the first release's macOS and Windows installers would be signed.
   - They now describe unsigned installers: the files and `SHA256SUMS.txt` on the releases page, how to check a download, and how to open the app the first time on each system. The release notes link that section (`docs/user/install.md#desktop-app`).
   - The README and the guide's home page describe version 1.0.0 as released, with its installers on the releases page ([#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90)).
   - At each release, these notes must still describe the release as it ships ([version places](#places-that-state-the-version)).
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

8. **Open risk for signing later: Gatekeeper's check on the hosted runner.** Not in the way of v1.0: only a signed build must pass Gatekeeper's distribution check, and an unsigned release only shows its result. A macOS signed build must pass `syspolicy_check distribution`. On the hosted runners it has printed "Internal Xprotect Error" for every build so far, unsigned ones included (for example [run 48421546890](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48421546890) and [48416642683](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48416642683)). If a notarised Developer ID build gets the same error, the release build fails at that step.
   - The first signed rehearsal settles this ([If you sign later](#release-environment-reviewers-and-pinned-signers), step 4). Every macOS build already prints, for information, `spctl --assess --type execute -vv` and `xcrun stapler validate -v`.
   - If the rehearsal shows the error for a notarised build, switch the release requirement to those two:
     - `spctl --assess --type execute` must exit 0, which means Gatekeeper allows the app; 3 means policy denies it (spctl(8)).
     - `xcrun stapler validate` must exit 0: a valid ticket is stapled to the app (stapler(1)). Any non-zero code fails. The man page lists `EX_NOINPUT` for a missing ticket, but on the hosted runner an app that was never notarised gave 65 ([run 48431874677](https://github.com/mbzuai-pai/ISD-Studio/actions/runs/48431874677)).
   - Record the outputs of all three in the rehearsal.
   - The unsigned rehearsals of [#85](https://github.com/mbzuai-pai/ISD-Studio/pull/85) printed the error again, for the app copied from a quarantined DMG, together with "Notary Ticket Missing" (exit 70). For that copy `spctl` printed "rejected" (exit 3), as for the DMG itself ("source=no usable signature").

## Places that state the version

`packaging/set_version.py` sets the eight values below, and `tests/test_version.py` fails when they disagree:

| File | Spelling |
| --- | --- |
| `pyproject.toml` (`[project]`) and `uv.lock` (the `isd-studio` entry) | PEP 440: `1.0.0`; a release candidate is `1.0.0rc1` |
| `apps/desktop/package.json`, and `package-lock.json` (top level and the root package) | Semantic Versioning: `1.0.0`; a release candidate is `1.0.0-rc.1` |
| `apps/desktop/src-tauri/tauri.conf.json` | Semantic Versioning, as above |
| `apps/desktop/src-tauri/Cargo.toml` and `Cargo.lock` (the `isd-studio` entry) | Semantic Versioning, as above |

Every other place that states Studio's version, and what to do at the release:

| Place | What it says | At the release |
| --- | --- | --- |
| `README.md`, status note | "version 1.0.0 is released", its installers on the releases page, not code-signed | Rewritten for `1.0.0` by [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90); update at the next release |
| `docs/user/index.md`, note "Version 1.0.0" | "This guide describes ISD Studio 1.0.0, its first release" | Rewritten for `1.0.0` by [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90); update at the next release |
| `docs/user/install.md`, the note "Version 1.0.0", step 1 (`git checkout v1.0.0`) and "Desktop app"; `docs/user/desktop/index.md`, "Get the app" | Version 1.0.0 is on the releases page; installers are attached to each release "starting with version 1.0.0", named `ISD.Studio_<version>_…`, with `SHA256SUMS.txt` ([#84](https://github.com/mbzuai-pai/ISD-Studio/pull/84), [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90)) | Update the note and step 1 at the next release; the installer names follow the script |
| `docs/user/beta.md`, `docs/user/beta-triage.md` | A guide for structured reports on 1.0.0, which was released without an external beta; testers run `git checkout v1.0.0` | Name the version under test at the next release or beta |
| `CHANGELOG.md` | "1.0.0 (2026-12-10)", final: no draft label, no "Before release" note ([#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90)) | Each release gets its own entry, headed `## <version>` and dated when it is released. The tag run refuses a release's entry still marked as a draft. A release candidate's notes use the entry of the release it leads to, as it is |
| Desktop sidebar | `v{__APP_VERSION__}`, from `package.json` through `vite.config.ts` | Follows the script |
| Installer file names | Tauri's `productName` and `version`, such as `ISD Studio_1.0.0_aarch64.dmg` | Follow the script |
| `apps/desktop/src/fixture/runtime.ts` | `isd_studio: "1.0.0"` (data for interface tests and screenshots), set by [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90) | Update with the screenshots |
| `docs/user/desktop/img/window.png` (from #79) | The sidebar's `v1.0.0`, regenerated by [#90](https://github.com/mbzuai-pai/ISD-Studio/pull/90); the other 20 screenshots did not change | Regenerate after each version change that is released, not for a release candidate. From `apps/desktop`: `npx playwright test --config scripts/docs/playwright.config.ts` |
| Comparison reports, `metrics.json` | `software.isd_studio`, from the installed package's metadata | Follows the script. The frozen service includes that metadata: PyInstaller collects it for the `metadata.version("isd-studio")` call, and the 1.0.0 rehearsal's DEB holds `isd_studio-1.0.0.dist-info` |
| Provider lock headers, `src/isd_studio/providers/locks/*.txt` | The uv version, date, RiboLoop revision and PyTorch version, not Studio's version | Nothing |
| Validation gate's environment line (`validation/results/results.md`) | The git commit (`studio: 9e1ba56` in the final run), not the version | Nothing; the final run writes its own |
| `validation/results/benchmark.md`, `cuda-final/benchmark.md`, `cuda/benchmark.md` and their JSON | The version that was measured: `ISD Studio 1.0.0rc1` in the final run, `0.5.0.dev0` in the CUDA run | Never edit; a new run writes its own |
| `bench-probes.md`, `v1.0-plan.md`, the Train tutorial | "Studio 0.5", "v0.5", "before version 1.0" as history | Nothing |

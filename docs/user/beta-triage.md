# Triage record

The maintainers use this page to record every finding from a test report, whether it was reproduced and what was decided. Version 1.0.0 was released without an external beta, and no report was received before it, so the tables below are still empty. Copy them into the release testing issue, [#26](https://github.com/mbzuai-pai/ISD-Studio/issues/26), or a shared document, and keep them up to date until the next release. Testers do not need to fill this in.

## How a finding is handled

1. **Record** each numbered finding from a [test report](https://github.com/mbzuai-pai/ISD-Studio/issues?q=is%3Aissue+%5BBeta%5D) as one row in the findings table. Refer to testers by a code (T01, T02, ...), not by name.
2. **Reproduce** it on the reported version, following the tester's steps. Record who reproduced it, when and on what system, or why it could not be reproduced.
3. **Rate** its severity and **decide** its disposition, using the definitions below. Give the reason in one sentence.
4. **Track** every fix in its own issue or pull request and link it.
5. **Verify** each fix on a later version, preferably by the original tester, and record the version.

The next release can go ahead only when every blocker is fixed and verified.

## Severity

| Severity | Definition |
| --- | --- |
| Blocker | A tester could not install Studio or complete a tutorial, or Studio gave a wrong or misleading scientific result or explanation. Blocks the next release. |
| Major | The tester finished only with a workaround or outside help, or an example failed its comparison. |
| Minor | A small defect or confusing wording that did not stop the tester. |
| Suggestion | A request for something new. |

## Disposition

| Disposition | Meaning |
| --- | --- |
| Fix in the next release | Required for the next release. Every blocker gets this disposition. |
| Fix later | Accepted, scheduled for a later version. |
| Documentation | Resolved by changing this guide. |
| No change | Working as intended, or outside scope. Give the reason. |
| Duplicate | Same as an earlier row; give its ID. |
| Cannot reproduce | Not reproduced after following the steps; ask the tester for more detail before closing. |

## Findings

| ID | Report | Tester | Version | System | Workflow and step | Finding | Reproduced (by, date, system) | Severity | Disposition and reason | Tracking | Verified fix (version, by) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B01 | | | | | | | | | | | |

## Example comparisons across computers

The stored expected outputs were produced on one computer. Record each tester's comparison results here to learn how much they vary.

| Report | Tester | System | Device | Predict: max probability difference | Interpret: max activation difference | Train: max prediction difference | All checks passed? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Reference | maintainers | macOS 15.7, Apple Silicon | CPU | 0 | 0 | 0 | yes |

## Testers

| Tester | Background (for example bench biologist, computational biologist, AI-agent builder) | System | Report | Finished |
| --- | --- | --- | --- | --- |
| T01 | | | | |

# Testing guide

Version 1.0.0 of ISD Studio was released without an external beta: no tester report was received before the release. If you would like to test it and send a structured report, this page tells you what to try, how long it takes and how to report what you find. Every report is read, and it helps fix problems in the next version.

The test covers Studio installed from source, with its command line, Python library, REST API and MCP server, and optionally the desktop app from the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases).

## What we want to learn

1. Can someone who has not seen Studio before install it and complete the three tutorials using only this guide?
2. Do the example projects reproduce their expected outputs on your computer?
3. Do the tutorials make clear what each result means and what it does not show?

Problems with any of these are valuable, including steps that worked but confused you.

## What you need

- A computer running macOS, Linux or Windows, with about 1 GB of free disk space. No GPU is needed. So far Studio and this guide have been tested only on macOS 15 on Apple Silicon. Reports from Linux and Windows are especially welcome, but expect problems there that we have not seen. The optional check with Studio's built-in stand-in for the model (`--test-double`) needs macOS or Linux.
- An internet connection during installation.
- About 1 to 1½ hours: about 10 minutes to install on a fast connection (longer on a slower one), 10–15 minutes for each tutorial and time to write your report.
- A GitHub account, to submit the report.
- Version 1.0.0: run `git checkout v1.0.0` after step 1 of the installation. Without it, you test the `main` branch; say so in your report.

RiboLoop's model files are licensed for noncommercial use only; see [Licences](licensing.md). Please test only for noncommercial purposes.

## What to do

Note the time when you start each step, and keep the terminal output until you have written your report.

| Step | What to do | What to record |
| --- | --- | --- |
| 1 | Follow [Install](install.md), steps 1 to 6. | Your operating system and processor. Any step that failed, needed a second attempt or was unclear. How long each setup command took. |
| 2 | Work through [Predict](tutorials/predict.md). | The `Result:` line and any `FAIL` or `note` rows. Whether the section "What the numbers mean" was clear. |
| 3 | Work through [Interpret](tutorials/interpret.md). | As for Predict. This example is the most sensitive to differences between computers, so the size of any difference is especially useful. |
| 4 | Work through [Train](tutorials/train.md). | As for Predict. |
| 5 | Disconnect from the network (turn off Wi-Fi) and run `uv run --no-sync python examples/run_project.py predict` again. Studio is designed to work offline after setup, but this has been checked only on macOS, and not by switching the network off (see [Working offline](install.md#working-offline)). | Whether it still matches. Any message about the network, even if the example matched. |
| 6 | Optional: install the desktop app from the [releases page](https://github.com/mbzuai-pai/ISD-Studio/releases) and repeat one tutorial in it, following [The desktop app](desktop/index.md). The installers are not code-signed: [Desktop app](install.md#desktop-app) in Install shows how to check one and open the app the first time. Nobody had opened a downloaded installer on a Mac or Windows computer by hand before the release, so this is especially useful. | The installer's file name and your system. What your browser and system showed the first time you opened the app, with the exact wording of each warning, and what you did. Which tutorial you repeated, and whether the app showed the tutorial's numbers. Any control you could not find or that behaved differently from the page. |
| 7 | Optional: follow [Scripts and AI agents](interfaces.md) to run a prediction and train a probe from the command line, Python, REST or MCP. | Which interfaces you tried. Any command whose output differed from the page or that you could not follow. |
| 8 | Optional: try Studio on a small set of your own published or synthetic sequences. | What you tried, what worked and what you missed. |

If a step fails and [Troubleshooting](troubleshooting.md) does not help, record it and move on to the next tutorial where possible.

## How to report

Submit one report per tester using the [beta test report form](https://github.com/mbzuai-pai/ISD-Studio/issues/new?template=beta-report.yml). Open a separate issue for any problem that needs its own discussion.

For each problem, give:

- the exact command you ran, or the desktop page and the controls you used;
- what you expected to happen;
- what happened, with the full message;
- whether you found a workaround.

When an example's comparison fails, attach its `comparison.json` and `run.json` from the results folder. Both are small text files.

**Reports are public.** Leave out unpublished sequences, credentials, account tokens and personal file paths: replace your home folder with `~` in pasted output. Report security vulnerabilities privately as described in [SECURITY.md](https://github.com/mbzuai-pai/ISD-Studio/blob/main/SECURITY.md).

## What happens to your report

The maintainers read every report, try to reproduce each finding and record a decision for it in a [triage table](beta-triage.md): fix in the next release, fix later, change the documentation, or no change, with the reason. Findings that would stop users from completing a tutorial, or that produce wrong or misleading results, block the next release until they are fixed and checked.

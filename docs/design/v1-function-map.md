# Where version 1.0 functions live in version 2.0

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** B02 (M0)
- **Related:** [Design system](design-system.md) (DS); [Workspace interaction](workspace-interaction.md) (WI).

The [v2.0 plan](../development/v2.0-plan.md) requires that all v1.0 manual scientific functionality remain accessible, and this map checks that every screen and manual action of the v1 desktop app has a place in v2.0. Each row gives a v1 action with the file it lives in, where it goes in v2.0, the DS or WI section that says so, the plan item that builds that place, and a verdict: **Has a place** (the design names it) or **Implied** (one place follows from a stated rule, named in the verdict). `Mod` is Command on macOS and Control elsewhere, as in WI.

## Gaps found, and what was decided

Drafting this map found seven things that v1 does and the design did not place. Each is decided in the pull request that adds the map, and the design documents now say so; no row below is left without a place.

1. **Importing a dataset.** A dropped file was only copied into `data/`. Now the Import dataset sheet, with v1's file chooser, preview and column mapping, opens from Explorer's menu, the palette or a dropped FASTA, CSV or TSV file (DS 4).
2. **Single sequence without a project.** v1 opens on that page with no project. Now Start with no project open lists Single sequence; its result can be exported and is not kept as an artifact (DS 4).
3. **What a job opens as.** A job opens in its tool's tab with its inputs and results filled in, as in v1. A job that no tool owns opens in the Job viewer (DS 4, DS 6).
4. **Hand-offs between tools.** Open in Atlas, Use in Predict and the others open the other tool in a new tab, filled in. A tab that an earlier hand-off filled and nobody has changed since is used again (DS 4).
5. **Model resources and head catalog.** They move to Settings, Models, next to the provider. A tool tab keeps the copy command for the model or head it has chosen (DS 4).
6. **`Mod+.` on the Jobs page.** On a running job in the lower panel's Jobs tab it stops that job. Stopping a job asks first everywhere, as in v1 (WI 4, WI 11).
7. **Jobs without a project.** The Jobs tab has a switch that shows every job on this computer. With no project open, `isd-studio jobs` lists them (DS 4).

Three things change for someone who knows v1, and the release notes must say so: `Mod+1` to `Mod+9` select tabs and `Mod+W` closes a tab; Single sequence exports on `Mod+E` and no longer on `Mod+S`; and Predict's results move with the arrow keys and no longer with `J` and `K`. One more follows from a project being a folder: a project opens in its own window, and New project asks for a folder as well as a name.

Who builds the places that no backlog item names: Start, the Tools section and Settings, About come with the shell (B03); the lower panel's Jobs tab with the lower panel's other views (B07); Settings, Models with the tool tabs (B05).

## Rules behind "Implied"

- **tool tab:** DS 4 (Where v1 goes): Single sequence, Predict, Train, Compare and Atlas each open as a canvas tab, and B05 fits the v1 `Workbench` layout into it. A tool tab holds everything its v1 page held, unless a row of DS 4's table says it moved.
- **Jobs tab:** DS 4 (Where v1 goes): the Jobs page becomes the Jobs tab of the lower panel, and what the page held comes with it.
- **Settings:** DS 4 (Where v1 goes): the provider panel and the licences and notices move to Settings, under Models and About.
- **kit:** DS 6: the v1 component kit stays as its README documents it, with its copy buttons, confirmations, dialogs, toasts and tooltips.
- **states:** DS 6: every component has a loading, an empty and an error state, and an error offers Retry. DS 2, principle 8: an unavailable control says why in its place.
- **inspector:** DS 4: the inspector shows the properties, provenance and versions of the resource in the focused viewer.
- **viewer:** DS 6: each format opens in its viewer, and a table opens in the Data table, as ADR 0003's example does for a dataset.

## Projects

The page of `apps/desktop/src/pages/Projects.tsx`, including its first-run state.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| First run: type a project name and choose Create project (`apps/desktop/src/pages/Projects.tsx`) | Start with no project open: New project | DS 4 (Start) | B03 | Has a place |
| First run: "Or classify one sequence without a project" (`apps/desktop/src/pages/Projects.tsx`) | Start with no project open lists Single sequence; its result can be exported and is not kept as an artifact | DS 4 (Start) | B03 | Has a place |
| New project, in the page header and beside All projects (`apps/desktop/src/pages/Projects.tsx`) | The project's menu at the head of the sidebar; Start | DS 4 (Where v1 goes, Start) | B03 | Has a place |
| Choose a project under All projects to make it active (`apps/desktop/src/pages/Projects.tsx`) | Project switcher (`Mod+O`) and Start's recent projects; the project opens in its own window | DS 4 (Where v1 goes); WI 11 | B03 | Has a place |
| Read the active project's counts: datasets, records, trained heads, runs (`apps/desktop/src/pages/Projects.tsx`) | Start: the project summary | DS 4 (Start) | B03 | Has a place |
| Go to Predict, Go to Train (`apps/desktop/src/pages/Projects.tsx`) | Start's manual tools; the Tools section | DS 4 (Start); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| See the project's datasets with source and record count (`apps/desktop/src/pages/Projects.tsx`) | Explorer: data | DS 4 (sidebar) | B06 | Has a place |
| Choose a dataset row to make it the dataset in use (`apps/desktop/src/pages/Projects.tsx`) | Each tool tab chooses its own dataset in its header, starting from the one last used in the project | DS 4 (Where v1 goes) | B05 | Has a place |
| Choose a FASTA, CSV or TSV file by dropping it on Dataset file (`apps/desktop/src/components/FileDrop.tsx`) | Drop onto Explorer or the canvas | DS 4 (Files from outside) | B06 | Has a place |
| Choose the file by browsing instead; Replace, Remove (`apps/desktop/src/components/FileDrop.tsx`) | The Import dataset sheet, from Explorer's menu, the palette, or a dropped FASTA, CSV or TSV file; it has the file chooser | DS 4 (Where v1 goes) | B06 | Has a place |
| Read the first 20 lines of the file before importing (`apps/desktop/src/pages/Projects.tsx`) | The Import dataset sheet, from Explorer's menu, the palette, or a dropped FASTA, CSV or TSV file; it has the preview | DS 4 (Where v1 goes) | B06 | Has a place |
| Column mapping: name the ID, sequence, target, group and split columns (`apps/desktop/src/pages/Projects.tsx`) | The Import dataset sheet, from Explorer's menu, the palette, or a dropped FASTA, CSV or TSV file; it has the mapping | DS 4 (Where v1 goes) | B06 | Has a place |
| Import dataset into the active project; a toast confirms, an error shows in place (`apps/desktop/src/pages/Projects.tsx`) | The Import dataset sheet copies the file into `data/` and makes it a dataset in one step | DS 4 (Where v1 goes, Files from outside) | B06 | Has a place |
| Record preview summary: records, length range, classes, splits, class bar (`apps/desktop/src/pages/Projects.tsx`) | Inspector of the dataset | DS 4 (inspector) | B06 | Implied: inspector |
| Record preview table: the first 20 records (`apps/desktop/src/pages/Projects.tsx`) | The dataset in the Data table viewer | DS 6 (viewers) | B05 or D04 | Implied: viewer |

## New project dialog

The dialog of `apps/desktop/src/app/NewProjectDialog.tsx`, opened from the project switcher and the Projects page.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open it from the project switcher or the Projects page (`apps/desktop/src/app/Sidebar.tsx`, `apps/desktop/src/pages/Projects.tsx`) | New project in the project switcher and on Start | DS 4 (Where v1 goes, Start) | B03 | Has a place |
| Type a project name and choose Create project; the new project becomes active, with a toast (`apps/desktop/src/app/NewProjectDialog.tsx`) | New project asks for a name and a folder, proposing a folder of that name in the person's documents; the project opens in its own window | DS 4 (Where v1 goes); ADR 0003 (`projects.create`) | B03 | Has a place |
| Cancel, or Escape (`apps/desktop/src/app/NewProjectDialog.tsx`) | The dialog's own close | DS 6 (kit) | B03 | Implied: kit |
| Read the service's error under the name field (`apps/desktop/src/app/NewProjectDialog.tsx`) | The dialog's error state | DS 6 | B03 | Implied: states |

## Jobs

The page of `apps/desktop/src/pages/Jobs.tsx`, with its "Stop job" confirmation.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+6` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | `LowerPanel`, Jobs tab; `Mod+J` opens the lower panel; the number of running jobs in the title row opens it | DS 4 (Where v1 goes); WI 11 | B03 (lower panel); B07 (Jobs tab) | Has a place |
| Read each job's status, number, operation, details or error, device and progress (`apps/desktop/src/pages/Jobs.tsx`) | Jobs tab | DS 4 (Where v1 goes) | B07 | Implied: Jobs tab |
| Filter by All, Running, Succeeded, Failed, Cancelled, with counts (`apps/desktop/src/pages/Jobs.tsx`) | Jobs tab | DS 4 (Where v1 goes) | B07 | Implied: Jobs tab |
| Open in Predict, Train, Compare or Atlas, by its button or by the row (`apps/desktop/src/pages/Jobs.tsx`) | The job opens in its tool's tab with its inputs and results filled in; a job that no tool owns opens in the Job viewer | DS 4 (Where v1 goes); DS 6 (viewers) | B05, B07 | Has a place |
| Cancel a queued or running job, then Stop job or Keep running (`apps/desktop/src/pages/Jobs.tsx`) | Jobs tab; stopping a job asks first, with the kit's confirmation | DS 4 (Where v1 goes); WI 4 | B07 | Has a place |
| `Mod+.` opens the stop confirmation of the newest running job (`apps/desktop/src/ScientificApp.tsx`) | `Mod+.` on a running job in the lower panel's Jobs tab stops it, after asking | WI 11; WI 4 | B07 | Has a place |
| A failed job shows its error in its row; a failed cancel shows a toast (`apps/desktop/src/pages/Jobs.tsx`) | Jobs tab | DS 4; DS 6 (kit) | B07 | Implied: Jobs tab |
| Jobs submitted from scripts, such as embeddings, are listed without an Open button (`apps/desktop/src/pages/Jobs.tsx`) | Jobs tab | DS 4 (Where v1 goes) | B07 | Implied: Jobs tab |
| Empty state: Go to Predict (`apps/desktop/src/pages/Jobs.tsx`) | The Jobs tab's empty state with the action that fills it | DS 6 | B07 | Implied: states |
| With no project, see every job, including jobs submitted without a project (`apps/desktop/src/ScientificApp.tsx`) | The Jobs tab's switch shows every job on this computer; with no project open, `isd-studio jobs` lists them | DS 4 (Where v1 goes) | B07 | Has a place |

## Single sequence

The page of `apps/desktop/src/SingleSequence.tsx`, with `apps/desktop/src/ProviderPanel.tsx` and `apps/desktop/src/ResultPanel.tsx`.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+2` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | Tools section, Start and the `Palette`; a tool tab | DS 4 (Where v1 goes); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| Use it with no project; v1 opens on this page (`apps/desktop/src/ScientificApp.tsx`) | Start with no project open lists Single sequence; its result can be exported and is not kept as an artifact | DS 4 (Start) | B03, B05 | Has a place |
| Read the provider's state: Ready, Setup required, Checking, Unavailable (`apps/desktop/src/ProviderPanel.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Provider setup: licences, model source, Copy setup command, Check again; it opens by itself when the provider is not set up, and Escape closes it (`apps/desktop/src/ProviderPanel.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Paste a sequence; the count against 1,022 nt and the letter check (`apps/desktop/src/SingleSequence.tsx`) | Single sequence tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Load example (`apps/desktop/src/SingleSequence.tsx`) | Single sequence tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Run locally, `Mod+Enter`; the note under it says why it cannot run (`apps/desktop/src/SingleSequence.tsx`) | Single sequence tab; `Mod+Enter` runs in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Read the result: top class, model probability, ranked probabilities (`apps/desktop/src/ResultPanel.tsx`, `apps/desktop/src/pages/predict/Probability.tsx`) | Single sequence tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Open Provenance (`apps/desktop/src/ResultPanel.tsx`) | Single sequence tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Export JSON to Downloads with `Mod+S`; the saved path shows (`apps/desktop/src/ResultPanel.tsx`, `apps/desktop/src/SingleSequence.tsx`) | Single sequence tab; the key becomes `Mod+E`, as in every tool tab, since `Mod+S` saves in a viewer; the release notes say so | DS 4 (Where v1 goes); WI 11 | B05, D07 | Has a place |

## Predict

The page of `apps/desktop/src/BatchPredict.tsx`, with its results (`apps/desktop/src/pages/predict/`), its export (`apps/desktop/src/ExportResults.tsx`) and its model resources (`apps/desktop/src/ModelCatalog.tsx`).

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+3` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | Tools section, Start and the `Palette`; a tool tab | DS 4 (Where v1 goes); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| See the dataset in use with its records and length range (`apps/desktop/src/BatchPredict.tsx`) | The tab's header chooses its dataset | DS 4 (Where v1 goes) | B05 | Has a place |
| Choose the foundation model (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose a released workflow, or a head trained in this project (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the head seed (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the device (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the precision, for a head whose card declares bfloat16 (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Type the observed variants, for Mutation effect (`apps/desktop/src/BatchPredict.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Copy the command that downloads the model or sets up the head, shown when either is missing (`apps/desktop/src/BatchPredict.tsx`) | Predict tab, in place | DS 4 (Where v1 goes); DS 2 (principle 8) | B05 | Implied: tool tab |
| Run prediction, `Mod+Enter`; the note under it says why it cannot run (`apps/desktop/src/BatchPredict.tsx`) | Predict tab; `Mod+Enter` runs in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Cancel job, then Stop job or Keep running; `Mod+.` (`apps/desktop/src/components/RunStatus.tsx`) | Predict tab; `Mod+.` stops the job in a tool tab, after asking | WI 11; WI 4 | B05 | Has a place |
| Read the run strip: status, message, progress, device, error (`apps/desktop/src/components/RunStatus.tsx`) | Predict tab; the number of running jobs in the title row | DS 4 (Where v1 goes) | B05, B03 | Implied: tool tab |
| Read the runtime's warnings above the results (`apps/desktop/src/pages/predict/PredictionResults.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose a record in the results table by click, Enter or Space (`apps/desktop/src/pages/predict/PredictionResults.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| J and K: next and previous record (`apps/desktop/src/pages/predict/PredictionResults.tsx`) | Predict tab; Up and Down move to the next and previous record, and `J` and `K` go; the release notes say so | DS 4 (Where v1 goes); WI 1 | B05 | Has a place |
| Read the chosen record: sequence and outputs for its kind of workflow (`apps/desktop/src/pages/predict/RecordInspector.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Copy sequence (`apps/desktop/src/pages/predict/RecordInspector.tsx`) | Predict tab | DS 6 (kit) | B05 | Implied: kit |
| Secondary structure: read the pair probability of Position from and Position to (`apps/desktop/src/pages/predict/RecordInspector.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Binding interface: choose a position to read its interface probabilities (`apps/desktop/src/pages/predict/RecordInspector.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Open in Atlas (`apps/desktop/src/pages/predict/RecordInspector.tsx`) | Atlas opens in a new tab, filled in; a tab that an earlier hand-off filled and nobody has changed since is used again | DS 4 (Where v1 goes) | B05 | Has a place |
| Open Provenance (`apps/desktop/src/pages/predict/PredictionResults.tsx`) | Predict tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Export: JSON, CSV or TSV, Selected record only, Export results, `Mod+E`, to Downloads (`apps/desktop/src/ExportResults.tsx`) | Predict tab; `Mod+E` exports in a tool tab | DS 4 (Where v1 goes); WI 11 | B05, D07 | Has a place |
| Open Model resources and head catalog; Refresh (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Read the foundation models: status, revision, cached revisions, licence (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Copy the Download, Update and Remove cached model commands for the model in use (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models; the Predict tab keeps the copy command for the model it has chosen | DS 4 (Where v1 goes) | B05 | Has a place |
| Search the head catalog by task; Previous and Next (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Choose a head to read and copy its path and setup command (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |
| Copy the command that downloads the head catalog (`apps/desktop/src/ModelCatalog.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Has a place |

## Train

The page of `apps/desktop/src/pages/train/ProbeTraining.tsx` and its charts.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+4` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | Tools section, Start and the `Palette`; a tool tab | DS 4 (Where v1 goes); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| See the dataset in use, its target and any records without one (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | The tab's header chooses its dataset | DS 4 (Where v1 goes) | B05 | Has a place |
| Name the predictor (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the frozen backbone; copy its download command when it is missing (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the device (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the task: Classification or Regression (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the head type: Linear or MLP (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the split strategy: Random, Group-based, Similarity-aware, Predefined column (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Set the split seed, train and validation fractions, and minimum aligned identity (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Preview split; read the partition counts and warnings (`apps/desktop/src/pages/train/SplitPreview.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Set epochs, learning rate and hidden width (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Train head, `Mod+Enter`; the note under it says why it cannot run (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab; `Mod+Enter` runs in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Cancel job, then Stop job or Keep running; `Mod+.` (`apps/desktop/src/components/RunStatus.tsx`) | Train tab; `Mod+.` stops the job in a tool tab, after asking | WI 11; WI 4 | B05 | Has a place |
| Read the held-out test metrics against the baseline, the warnings and the calibration slope (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read the provenance badges; Copy dataset fingerprint (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes); DS 6 (kit) | B05 | Implied: tool tab |
| Export the test predictions: format, Export results, `Mod+E` (`apps/desktop/src/ExportResults.tsx`) | Train tab; `Mod+E` exports in a tool tab | DS 4 (Where v1 goes); WI 11 | B05, D07 | Has a place |
| Loss by epoch: read each epoch by pointer, or with the arrow keys, Home and End (`apps/desktop/src/pages/train/LossChart.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read predicted against observed, or the confusion matrix with each cell's count on hover (`apps/desktop/src/pages/train/ObservedPredicted.tsx`, `apps/desktop/src/pages/train/ConfusionMatrix.tsx`) | Train tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| See the saved project heads (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab; Explorer also lists them as artifacts | DS 4 (Where v1 goes, sidebar) | B05, B06 | Implied: tool tab |
| Export saved head: its weights as JSON, to Downloads (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Train tab | DS 4 (Where v1 goes) | B05, D07 | Implied: tool tab |
| Use in Predict, and Reload predictor with this head (`apps/desktop/src/pages/train/ProbeTraining.tsx`) | Predict opens in a new tab, filled in; a tab that an earlier hand-off filled and nobody has changed since is used again | DS 4 (Where v1 goes) | B05 | Has a place |

## Compare

The page of `apps/desktop/src/pages/compare/Compare.tsx` and its result.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+7` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | Tools section, Start and the `Palette`; a tool tab | DS 4 (Where v1 goes); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| With no project: Go to Projects (`apps/desktop/src/pages/compare/Compare.tsx`) | The tab's empty state with the action that fills it | DS 6 | B05 | Implied: states |
| Select the heads to compare among the finished training jobs (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read why the selected jobs cannot be compared, and which jobs of a reopened comparison are gone (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the reference job (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Name the report (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the unit of analysis (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Set the seed (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Compare heads, `Mod+Enter` (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare tab; `Mod+Enter` runs in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Cancel job, then Stop job or Keep running; `Mod+.` (`apps/desktop/src/components/RunStatus.tsx`) | Compare tab; `Mod+.` stops the job in a tool tab, after asking | WI 11; WI 4 | B05 | Has a place |
| Empty state: Go to Train (`apps/desktop/src/pages/compare/Compare.tsx`) | The tab's empty state with the action that fills it | DS 6 | B05 | Implied: states |
| Read the summary, the warnings and the caveats (`apps/desktop/src/pages/compare/ComparisonResult.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read the interval chart and the tables of estimates and differences (`apps/desktop/src/pages/compare/ComparisonResult.tsx`, `apps/desktop/src/pages/compare/IntervalChart.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read how the uncertainty was computed (`apps/desktop/src/pages/compare/ComparisonResult.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read all held-out metrics (`apps/desktop/src/pages/compare/ComparisonResult.tsx`) | Compare tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Export report files to a new folder in Downloads, `Mod+E` (`apps/desktop/src/pages/compare/ComparisonResult.tsx`) | Compare tab; `Mod+E` exports in a tool tab | DS 4 (Where v1 goes); WI 11 | B05, D07 | Has a place |
| Reopen a comparison from Jobs with its setup filled in from that job (`apps/desktop/src/pages/compare/Compare.tsx`) | Compare opens in a new tab, filled in; a tab that an earlier hand-off filled and nobody has changed since is used again | DS 4 (Where v1 goes) | B05 | Has a place |

## Atlas

The page of `apps/desktop/src/pages/atlas/Atlas.tsx` and its inspection result.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the page from the sidebar, `Mod+5` or the palette (`apps/desktop/src/app/Sidebar.tsx`) | Tools section, Start and the `Palette`; a tool tab | DS 4 (Where v1 goes); WI 9 | B05 (tool tab); B03 (Tools section) | Has a place |
| Choose the SAE release; read its state, size, cached evidence and licence (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Copy the SAE's setup command, or the concept index command (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab, in place | DS 4 (Where v1 goes); DS 2 (principle 8) | B05 | Implied: tool tab |
| Refresh Atlas resources (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Search features by index or concept; Previous and Next (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the feature (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Type or paste the RNA sequence (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Use dataset record: choose a record of the dataset in use (`apps/desktop/src/pages/atlas/Atlas.tsx`, `apps/desktop/src/components/Combobox.tsx`) | Atlas tab; its header chooses the dataset | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Use current sequence: the one from Single sequence or from Open in Atlas (`apps/desktop/src/pages/atlas/Atlas.tsx`) | The hand-off itself: Open in Atlas from Single sequence or Predict fills the Atlas tab, so no sequence is shared between tabs | DS 4 (Where v1 goes) | B05 | Has a place |
| Type the known structure as dot-bracket (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the stages to compare, the attention call and the attention head (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Choose the device (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Inspect feature, `Mod+Enter` (`apps/desktop/src/pages/atlas/Atlas.tsx`) | Atlas tab; `Mod+Enter` runs in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Cancel job, then Stop job or Keep running; `Mod+.` (`apps/desktop/src/components/RunStatus.tsx`) | Atlas tab; `Mod+.` stops the job in a tool tab, after asking | WI 11; WI 4 | B05 | Has a place |
| Read the provenance badges: model, SAE, attention call and head, numerics (`apps/desktop/src/pages/atlas/Inspector.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Move the nucleotide cursor along the tracks by clicking a lane, or with Left and Right (`apps/desktop/src/pages/atlas/Tracks.tsx`) | Atlas tab; DS 6 names the Track viewer for SAE features along a sequence, with WI 1's cursor keys | DS 6 (viewers); WI 1 | B05 or D04 | Has a place |
| Choose a cell of the attention map by click or with the arrow keys, pooled for long sequences (`apps/desktop/src/pages/atlas/AttentionMap.tsx`) | Atlas tab; DS 6 names the Map viewer for attention maps | DS 6 (viewers); WI 1 | B05 or D04 | Has a place |
| Set the nucleotide cursor and the attention target by number (`apps/desktop/src/pages/atlas/Inspector.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read the cursor readout: nucleotide, activation, attention, stage values and partners (`apps/desktop/src/pages/atlas/Inspector.tsx`) | Atlas tab; WI 1's `ReadoutLine` does the same in viewers | DS 4 (Where v1 goes); WI 1 | B05 | Implied: tool tab |
| Choose the attention colour scale: map maximum, row maximum, fixed 0–1 (`apps/desktop/src/pages/atlas/Inspector.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Show annotated pairs on the map (`apps/desktop/src/pages/atlas/Inspector.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |
| Read the concept evidence; open a supporting example to read its title; copy the setup command (`apps/desktop/src/pages/atlas/Evidence.tsx`) | Atlas tab | DS 4 (Where v1 goes) | B05 | Implied: tool tab |

## Outside the screens

v1 also does things around its pages. v2.0 must keep them.

### Sidebar, top bar and window

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Go to a page from the sidebar, grouped as Workspace, Models and Atlas (`apps/desktop/src/app/Sidebar.tsx`, `apps/desktop/src/app/nav.ts`) | Tools section for the tools, the lower panel for Jobs, the project switcher and Start for Projects | DS 4 (Where v1 goes) | B03 | Has a place |
| See how many jobs run, as a badge on Jobs (`apps/desktop/src/app/Sidebar.tsx`) | `TitleRow`: the number of running jobs | DS 4 (shell) | B03 | Has a place |
| Collapse or expand the sidebar; the choice is remembered (`apps/desktop/src/app/TopBar.tsx`, `apps/desktop/src/ScientificApp.tsx`) | The title row's sidebar toggle and `Mod+B`; layout persists | DS 4 (shell); WI 11 | B03 | Has a place |
| In a narrow window, open the sidebar over the page and close it by clicking outside (`apps/desktop/src/ScientificApp.tsx`) | Below 1,180 px the sidebar opens as a `Sheet` | DS 4 (Window widths) | B03 | Has a place |
| Read the local runtime's state, and Retry when it is unavailable (`apps/desktop/src/app/Sidebar.tsx`) | `ShellNotice`: shown when the service does not run; "Studio's service has stopped" with Restart | DS 4 (shell); WI 10 | B03 | Has a place |
| Read an error above the page, with Retry (`apps/desktop/src/ScientificApp.tsx`) | The failing region's error state | DS 6; WI 10 | B03, B05 | Implied: states |
| "This page could not be shown": Try again, or go to Projects or Jobs (`apps/desktop/src/app/PageErrorBoundary.tsx`) | The tab's error state with Retry; the other tabs stay usable | DS 6 | B05 | Implied: states |
| Read the provider and whether it is set up, at the sidebar's foot (`apps/desktop/src/app/Sidebar.tsx`) | Settings, Models | DS 4 (Where v1 goes) | B05 | Implied: Settings |
| Read Studio's version, at the sidebar's foot (`apps/desktop/src/app/Sidebar.tsx`) | Settings, About | DS 4 (Settings) | B03 | Implied: Settings |
| Read the breadcrumb: project, dataset in use, page (`apps/desktop/src/app/TopBar.tsx`) | The project's name at the head of the sidebar; the `TabStrip` names the tab | DS 4 (shell); DS 6 | B03 | Has a place |
| Switch the dataset in use from the top bar (`apps/desktop/src/app/TopBar.tsx`) | Each tool tab chooses its own dataset in its header | DS 4 (Where v1 goes) | B05 | Has a place |
| Search… opens the command palette (`apps/desktop/src/app/TopBar.tsx`) | Search in the sidebar and `Mod+K`: the `Palette` | DS 4 (shell) | B03 | Has a place |
| Move the window by dragging the top bar (`apps/desktop/src/app/TopBar.tsx`) | The empty parts of the title row on macOS; the system's title bar on Windows and Linux | DS 4 (shell) | B03 | Has a place |

### Project switcher

The popover at the top of the sidebar, in `apps/desktop/src/app/Sidebar.tsx`.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open the switcher (`apps/desktop/src/app/Sidebar.tsx`) | The project's menu at the head of the sidebar, also on `Mod+O` | DS 4 (Where v1 goes); WI 11 | B03 | Has a place |
| Find a project by typing (`apps/desktop/src/app/Sidebar.tsx`) | The project switcher | DS 4 (Where v1 goes) | B03 | Implied: kit |
| Choose a project; the active one is ticked (`apps/desktop/src/app/Sidebar.tsx`) | The project opens in its own window | DS 4 (Where v1 goes) | B03 | Has a place |
| New project (`apps/desktop/src/app/Sidebar.tsx`) | The project switcher; Start | DS 4 (Where v1 goes, Start) | B03 | Has a place |

### Command palette

The dialog of `apps/desktop/src/app/CommandPalette.tsx`.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Open it with `Mod+K` or Search…; close it with Escape or `Mod+K` (`apps/desktop/src/ScientificApp.tsx`) | `Palette`, on `Mod+K` and `Mod+Shift+P`; Escape closes it | DS 6 (shell); WI 11 | B03 | Has a place |
| Jump to a page; its shortcut is shown (`apps/desktop/src/app/CommandPalette.tsx`) | `Palette` finds tools by name | DS 4 (Where v1 goes); WI 9 | B03 | Has a place |
| Find a record of the dataset in use by its ID (`apps/desktop/src/app/CommandPalette.tsx`) | `Palette` filters resources | DS 6 (shell) | B03 | Has a place |
| Open that record in Atlas (`apps/desktop/src/app/CommandPalette.tsx`) | Atlas opens in a new tab, filled in; a tab that an earlier hand-off filled and nobody has changed since is used again | DS 4 (Where v1 goes) | B05 | Has a place |
| Search Atlas features for the typed text (`apps/desktop/src/app/CommandPalette.tsx`) | Atlas opens in a new tab, filled in; a tab that an earlier hand-off filled and nobody has changed since is used again, with the query | DS 4 (Where v1 goes) | B05 | Has a place |
| Switch to another project (`apps/desktop/src/app/CommandPalette.tsx`) | `Palette`: every shortcut is also a command | WI 11 | B03 | Has a place |
| Open the licences and notices, also found by "licences", "legal", "about" or "help" (`apps/desktop/src/app/CommandPalette.tsx`) | Settings, About; the `Palette` finds commands | DS 4 (Where v1 goes); DS 6 (shell) | B03 | Has a place |
| Move with Up and Down, open with Enter (`apps/desktop/src/app/CommandPalette.tsx`) | `Palette` | DS 6 (shell) | B03 | Implied: kit |

### Keyboard shortcuts

Listed in `apps/desktop/src/ScientificApp.tsx`; the rule that page keys ignore dialogs and the shell is in `apps/desktop/src/lib/shortcuts.ts`. Keys inside one page are in that page's table.

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| `Mod+1` to `Mod+7`: Projects, Single sequence, Predict, Train, Atlas, Jobs, Compare (`apps/desktop/src/ScientificApp.tsx`) | `Mod+1` to `Mod+9` select tabs; tools are found by name in the `Palette` | DS 4 (Where v1 goes); WI 11 | B03 | Has a place |
| `Mod+K`: the command palette (`apps/desktop/src/ScientificApp.tsx`) | `Mod+K`: search and commands | WI 11 | B03 | Has a place |
| `Mod+O`: go to Projects (`apps/desktop/src/ScientificApp.tsx`) | `Mod+O`: switch project | DS 4 (Where v1 goes); WI 11 | B03 | Has a place |
| `Mod+Enter`, `Mod+.`, `Mod+E`: run, cancel, export on a page (`apps/desktop/src/ScientificApp.tsx`) | The same in a tool tab | DS 4 (Where v1 goes); WI 11 | B05 | Has a place |
| Escape closes the palette (`apps/desktop/src/ScientificApp.tsx`) | Escape closes the topmost peek, menu, sheet or overlay | WI 11 | B03 | Has a place |
| Page keys do nothing while a dialog is open or focus is in the sidebar or top bar (`apps/desktop/src/lib/shortcuts.ts`) | Focus decides what a key does | WI 11 | B03 | Has a place |
| `Mod+W` closes the window, from the default macOS menu (`apps/desktop/src-tauri/src/main.rs`) | `Mod+W` closes the tab; `Mod+Shift+W` closes the window | WI 11 | B03 | Has a place |

### Licences, notices and messages

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Licences and third-party notices, at the sidebar's foot, opens the bundled file in the system's viewer (`apps/desktop/src/app/notices.ts`, `apps/desktop/src/app/Sidebar.tsx`) | Settings, About | DS 4 (Where v1 goes) | B03 | Has a place |
| The same from the macOS Help menu (`apps/desktop/src-tauri/src/main.rs`) | Settings, About; the design does not mention the native menus | DS 4 (Where v1 goes) | B03 | Implied: Settings |
| Toasts that confirm an action: Created, Imported, Exported, Saved the report files; toasts for some errors (`apps/desktop/src/ScientificApp.tsx`, `apps/desktop/src/pages/Projects.tsx`, `apps/desktop/src/ExportResults.tsx`) | Toasts from the kit | DS 6 (kit) | B03 | Implied: kit |
| Copy buttons on commands, sequences and hashes; if copying fails, the text is selected (`apps/desktop/src/components/CodeBlock.tsx`) | `CodeBlock` from the kit | DS 6 (kit) | B03 | Implied: kit |
| Read a rounded number's exact value on hover (`apps/desktop/src/components/Metric.tsx`, `apps/desktop/src/pages/predict/Headline.tsx`) | `Metric` from the kit | DS 6 (kit) | B03 | Implied: kit |
| Screen-reader announcements: a run done with its top class, loading, copied (`apps/desktop/src/SingleSequence.tsx`, `apps/desktop/src/components/CodeBlock.tsx`) | Polite announcements, including a job finishing | DS 8 | every interface issue; B10 audits | Has a place |

### What the window remembers

| Action | Where in 2.0 | Design | Plan item | Verdict |
| --- | --- | --- | --- | --- |
| Reopen on the last page (`apps/desktop/src/ScientificApp.tsx`) | Open tabs persist for each project under `isd.layout.v2:<project key>` | DS 4 (shell) | B03 | Has a place |
| Reopen the last active project (`apps/desktop/src/ScientificApp.tsx`) | One window per project; Start lists recent projects | DS 4 (Where v1 goes, Start) | B03 | Has a place |
| Remember the dataset in use for each project (`apps/desktop/src/ScientificApp.tsx`) | A tool tab starts from the dataset last used in the project | DS 4 (Where v1 goes) | B05 | Has a place |
| Remember whether the sidebar is collapsed (`apps/desktop/src/ScientificApp.tsx`) | Toggles persist for each project | DS 4 (shell) | B03 | Has a place |

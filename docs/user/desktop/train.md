# Train and compare in the app

This page repeats the [Train tutorial](../tutorials/train.md) in the app: train a linear probe that predicts the GC fraction of 60 synthetic RNAs from the frozen 10M-Alpha embeddings, score it on held-out records, then train an MLP probe and compare the two on the same test records. Read the tutorial for what the numbers mean and what they do not show.

The screenshots show the app's demonstration workspace, not real data or results (see [the desktop app](index.md)). In particular, the demonstration training result and comparison below are not the tutorial's, even where a setting matches: their datasets, records and numbers are invented.

## Train a probe

1. In a project, import `examples/train/gc-content.csv` with **Target column** `gc_fraction`, and make it the dataset in use ([Projects, data and jobs](projects.md)). Its `split` column is matched by name.
2. Open **Train**. Under **Predictor**, set:
    - **Predictor name:** for example `GC fraction, linear probe`;
    - **Frozen backbone:** `10M-Alpha`;
    - **Device:** **CPU**, to reproduce the tutorial's reference;
    - **Task:** **Regression**, because the target is a number;
    - **Head type:** **Linear**.
3. Under **Data and held-out split**, the dataset card confirms the target column. Choose **Split strategy** **Predefined column**, which uses the file's `split` column, and keep **Split seed** `42`.
4. Choose **Preview split**. The bar shows how many records each partition gets: here 40 for training, 10 for validation and 10 for test.
5. **Training parameters** shows 50 epochs and learning rate 0.01, the tutorial's settings. Choose **Train head**.

![The Training setup column for a demonstration regression dataset: predictor name, frozen backbone, device, task and head type; the dataset with its numeric target; split strategy and seed; the previewed split; training parameters; and the Train head button.](img/train-setup.png){ width="384" }

Only the head is trained; the backbone stays frozen. The other split strategies are **Random**, **Group-based**, which keeps records with the same imported group label in one partition, and **Similarity-aware**, which keeps records together when their aligned identity reaches **Minimum aligned identity** (0.8 by default). For every strategy except **Predefined column**, set **Train fraction** and **Validation fraction**. The Train tutorial explains [when each split is appropriate](../tutorials/train.md#what-the-numbers-mean), and [What Studio checks](../checks.md#held-out-splits) what the similarity split does not control.

### Read the result

**Held-out test metrics** gives one tile per metric, scored once on the test records. Where the baseline has a value, a tile says how far the probe is from it and whether that is better; the baseline is the training mean for regression and the most common training label for classification. For a regression probe the tiles are MAE, RMSE, R2 (R²), Spearman, which is not defined for the baseline, and the calibration slope; for a classifier, accuracy and macro F1. Warnings, for example a probe that does worse than its baseline, appear above the tiles.

![Held-out test metrics of a demonstration regression head: MAE, RMSE, R² and Spearman tiles compared with the baseline, the calibration slope, and the head's provenance and export.](img/train-metrics.png){ width="799" }

With the tutorial's settings, the app runs the same training job as the example script, so it should show the tutorial's result: epoch 29 selected, test RMSE 0.149 against 0.311 for the baseline, R² 0.77, Spearman 0.95 and calibration slope 0.74, with no warnings.

**Loss by epoch** plots the training and validation loss of every epoch and marks the epoch that was kept: for regression, the one with the lowest validation loss. **Predicted against observed** plots each test record's prediction against its true value (a classifier shows a confusion matrix instead).

![Loss by epoch for a demonstration head: training and validation loss on a log scale, with the selected epoch marked.](img/train-loss.png){ width="799" }

The trained head is saved in the project and listed under **Saved project heads**. **Use in Predict**, or **Reload predictor with this head** above the metrics, opens Predict with it selected under **Trained in this project**. **Export saved head** saves its weights and settings as JSON.

## Compare two heads

1. Train a second head on the same dataset with the same split: change **Head type** to **MLP** and the name, for example `GC fraction, MLP probe`, and choose **Train head** again. **Hidden width** under **Training parameters** is 32, Studio's default.
2. Open **Compare**. **Heads to compare** lists the project's finished training jobs, with each head's backbone, type, primary metric, dataset and split. Select the linear and the MLP head.
3. **Reference job** is the head the others are compared with: choose the linear one, as the tutorial does. Optionally give a **Report name**. Keep **Unit of analysis** at **Follow the split** and **Seed** at 42.
4. Choose **Compare heads**.

![The Comparison setup column with two demonstration regression heads selected, the reference job, report name, unit of analysis and seed, and the Compare heads button.](img/compare-setup.png){ width="384" }

Studio compares heads only when they were trained for the same task on the same dataset and held out the same test records with the same targets. Otherwise the setup says why and **Compare heads** stays unavailable.

### Read the comparison

The summary names the number of held-out records, the task, the primary metric and the split. Warnings under it say how the uncertainty was handled, for example that an interval is approximate or not reported, and why.

![The summary of a demonstration comparison: 6 held-out records, regression, RMSE, predefined split, the dataset and its fingerprint, followed by three warnings about the analysis unit and the intervals.](img/compare-summary.png){ width="799" }

The next card plots each head's RMSE and its difference from the reference, then lists them in two tables. **Differences from reference job** gives each difference with its interval, the p-value of the paired sign-flip test (marked exact when every sign pattern was counted), the smallest p-value the test could reach with this many units, and the number of units that differ. Below, **Analysis unit**, **Paired test**, **Score intervals** and **Difference intervals** state how each number was computed and, for each interval, whether it is reported as a 95% interval, as approximate, or not at all, with the coverage Studio measured in simulation.

![The RMSE card of a demonstration comparison: a plot of each head's RMSE and of the difference from the reference, the tables of estimates and differences, and the details of the analysis unit, paired test and intervals.](img/compare-rmse.png){ width="799" }

With the tutorial's two probes, the comparison should match the tutorial's: RMSE 0.149 for the linear and 0.093 for the MLP probe, with no interval for either; a difference of −0.056 with an approximate interval from −0.173 to 0.061; and p = 0.367. The tutorial's section [Compare two probes](../tutorials/train.md#compare-two-probes) explains what these allow you to conclude: here, not that either probe has the lower error. [What Studio checks](../checks.md#comparison-intervals) summarises when an interval is labelled, approximate or withheld.

**All held-out metrics** recomputes every metric of each head from its held-out predictions. **Export report files** saves the comparison's four files, `report.md`, `metrics.json`, `predictions.csv` and `figure.svg`, in a new folder in your Downloads folder.

![The Report files card after export: the four files of the report with their artifact numbers, and the folder they were saved to.](img/compare-report.png){ width="799" }

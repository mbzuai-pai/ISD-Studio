# Predict in the app

This page repeats the [Predict tutorial](../tutorials/predict.md) in the app: classify the seven RNAs of `examples/predict/input.fasta` with RiboLoop's released ncRNA classification head, then classify one sequence on its own. Read the tutorial for what the numbers mean and what they do not show.

The screenshots show the app's demonstration workspace, not real data or results (see [the desktop app](index.md)).

## Predict over a dataset

1. In a project, import `examples/predict/input.fasta` and make it the dataset in use ([Projects, data and jobs](projects.md)).
2. Open **Predict**. **Data in use** names the dataset and its length range.
3. Under **Model**, choose:
    - **Foundation model:** `10M-Alpha`;
    - **Workflow / head:** **RNA classification**, under **Released workflows**;
    - **Head seed:** `44`;
    - **Device:** **CPU**, the device of the tutorial's reference. **Automatic** uses the best device that Studio's setup made available on this computer (see [PyTorch builds](../install.md#pytorch-builds)).

    The box under the choices names the head that will run, `10M-Alpha/function/ncrna_class/seed-44`, and its depth, 12.
4. Choose **Run prediction**.

![The Prediction setup column: the dataset in use, then Foundation model, Workflow / head, Head seed and Device, the head path with its depth, and the Run prediction button.](img/predict-setup.png){ width="384" }

When **Run prediction** is unavailable, the text under it says why: for example, the model or head is not set up yet, or some records are outside the workflow's length range.

### Read the results

When the job has finished, **Prediction results** lists every record with its length, top class and that class's probability. Choose a record, or move with J and K, to see its sequence and all its class probabilities, highest first. **Open in Atlas** opens the record's sequence on the [Atlas](atlas.md) page.

![Prediction results for a demonstration dataset: a table of records with their top class and probability, and the selected record's class probabilities.](img/predict-results.png){ width="799" }

With the tutorial's settings on the CPU, the app runs the same job as the example script, so it should show the tutorial's numbers: tRNA for `1EHZ_1` and `2ZZN_2`, Ribozyme (0.69) for the adenine riboswitch `1Y26_1`, and so on. The table shows three decimals, and probabilities between 0.9995 and 1, such as tRNA's 0.9999953, as `>0.999`.

**Provenance**, at the foot of the results, records how the result was made: the job, the model and its revision, the workflow, the head, the seed, the device and the backbone precision with its source and the precision the head card declares (see [Backbone precision](../tutorials/predict.md#backbone-precision)).

![The same results with Provenance opened: job, model, model revision, workflow, head, seed, device, backbone precision, precision source and head card precision.](img/predict-provenance.png){ width="799" }

To save the result, choose a format (JSON, CSV or TSV) and **Export results**. **Selected record only** exports just the chosen record.

### Other workflows and trained heads

**Workflow / head** also offers the model's other released workflows: **Secondary structure** (candidate base pairs), **Mutation effect** (the model's log odds of each variant you give under **Observed variants**, one per line), **RNA–protein binding** (PUM2 binding, for RNAs of exactly 100 nucleotides) and **Molecular binding interface** (per-position interface probabilities). Heads you trained in the project are listed under **Trained in this project** ([Train and compare](train.md)).

For the three 160M-Beta heads whose head card declares bfloat16, a **Precision** choice appears under **Device**: **Default for this device**, `float32` or `bfloat16`. The tutorial's [Backbone precision](../tutorials/predict.md#backbone-precision) section explains the choice and how much it changes the numbers.

### Model files and the head catalog

**Model resources and head catalog**, under the results, lists the foundation models with their status, revision and licence, and lets you search the catalog of released heads by task. When the chosen model or head is not set up, the setup column shows its command under **Download 10M-Alpha · run in your terminal** or **Set up this head · run in your terminal**. Copy it, run it in a terminal, then choose **Refresh** at the right of the **Model resources and head catalog** header. That section sits under the results and is closed until you open it.

![Model resources and head catalog opened: a table of foundation models with their status, revision and licence, and a search box for the head catalog.](img/predict-resources.png){ width="799" }

## Classify one sequence

The **Single sequence** page classifies one RNA with the same released head as the tutorial: 10M-Alpha's ncRNA classification head, seed 44, at depth 12.

1. Paste the sequence into **RNA sequence**, or choose **Load example** for yeast tRNA-Phe, the example of the head's published model card (record `1EHZ_1` of the tutorial).
2. Choose **Run locally**.

The result shows the top class, its probability and the **Ranked probabilities** of every class. For tRNA-Phe the tutorial's result is tRNA with probability 0.9999953. **Export JSON** saves the result, and **Provenance** records the model, head and revisions. If the RiboLoop provider is not set up, **Provider setup** shows the command to run.

![The Single sequence page: Prediction setup with the provider and the RNA sequence, and a demonstration Result with the top class and ranked probabilities.](img/single-sequence.png)

The page accepts A, C, G and U, upper or lower case, with spaces and line breaks ignored, and up to 1,022 nucleotides.

# Projects, data and jobs

A **project** keeps datasets, trained heads and runs together. Every page works on the active project, and Predict, Train and Atlas work on its **dataset in use**. This page shows how to set them up for the tutorials, and how to follow the jobs they start.

The screenshots show the app's demonstration workspace, not real data (see [the desktop app](index.md)).

## Create a project

The first time you open Studio, the Projects page says **Start your first project**: type a name under **New project name** and choose **Create project**. Later, choose **New project** on the Projects page, or in the project switcher at the top of the sidebar, type a **Project name**, for example "Tutorials", and choose **Create project**. The new project becomes the active one.

![The New project dialog, with a Project name field and the buttons Cancel and Create project.](img/new-project.png){ width="464" }

The Projects page lists **All projects** on the left; choose one to make it active. The card beside it summarises the active project, and **Go to Predict** and **Go to Train** open those pages.

![The Projects page of a demonstration project: the list of all projects, the active project with its counts, and its datasets with the one in use marked.](img/projects.png)

## Import a dataset

Studio imports FASTA, CSV and TSV files. A FASTA file gives each record's ID (the first word of its header line) and sequence. A CSV or TSV file has one row per record and can also give a target to predict, a group and a partition.

1. Under **Import dataset** (**Import your first dataset** in a new project), drop the file on **Dataset file**, or choose **browse**. Studio shows the first lines of the file.
2. For a CSV or TSV file, open **Column mapping**. Studio matches the columns named `id`, `sequence`, `target`, `group` and `split` by name; type another header into **Id column**, **Sequence column**, **Target column**, **Group column** or **Split column** if yours differs. Leave a field empty to keep the match by name.
3. Choose **Import dataset**. The text beside the button names the project it goes into.

![The Import dataset card after choosing a CSV file: the file name with Replace and Remove, a preview of its first lines, and the opened Column mapping with five column fields.](img/import-dataset.png)

For the tutorials, import these files from the `examples` folder of your Studio copy:

| File | Column mapping | Used in |
| --- | --- | --- |
| `examples/predict/input.fasta` | none (FASTA) | [Predict](predict.md) |
| `examples/train/gc-content.csv` | **Target column** `gc_fraction`; the `split` column is matched by name | [Train and compare](train.md) |

When the import succeeds, the dataset appears under **Datasets** and its records under **Record preview**, with the number of records, their lengths, the target classes and the partition counts. Studio checks the file's layout when it imports it: every named column must exist, and every row needs an ID and a sequence. It checks the sequences themselves, for example their letters and lengths, when a job uses them, and names the record it cannot use.

## Choose the dataset in use

The row marked **In use** under **Datasets** is the dataset that Predict, Train and Atlas work on. Choose another row, or choose the dataset's name in the top bar, to switch.

## Follow jobs

Every run on Predict, Train, Compare and Atlas is a **job** of the active project. (A Single sequence prediction is not a job: it runs at once and does not appear on the Jobs page.) A page that starts a job shows its progress at the top of its results; the Jobs page lists them all, including jobs submitted from scripts through the Python library or the command line, such as embeddings, which no page starts.

![The Jobs page of a demonstration project: filters by status, and a table of jobs with their status, number, operation, details, device and progress, and links to open each result.](img/jobs.png)

- The filters at the top show all jobs, or only those that are running, succeeded, failed or cancelled.
- **Open in Predict**, **Open in Train**, **Open in Compare** and **Open in Atlas** open a job on its page, whether it succeeded, failed or was cancelled.
- **Cancel** stops a queued or running job after you confirm with **Stop job**.
- A failed job shows Studio's message in its row. [Troubleshooting](../troubleshooting.md) explains the common ones.

Jobs keep running while you work on other pages, but not after you close the app. A job that was still queued or running then is marked as failed the next time Studio starts, with the message "Runtime stopped before completion".

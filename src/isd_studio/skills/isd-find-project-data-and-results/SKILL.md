---
name: isd-find-project-data-and-results
description: Explains what an ISD Studio project folder holds and where its sequence datasets, results and records of past work are. Use when somebody asks what is in a project, where a dataset, a file or an earlier result is, or what has been done in the project so far.
license: Apache-2.0
compatibility: Written for project folders of ISD Studio 2.0 (project format 1). Reading the project database needs Python or the sqlite3 program.
metadata:
  version: "1.0.0"
---

# Find the data and results of an ISD Studio project

Look only as far as the question needs.

## Check that this is a project folder

A project of ISD Studio 2.0 has `.isd/project.json` in its top folder: JSON with the
project's `name`, `uuid` and `format`. This page is written for format 1. Without that file,
this is not such a folder. Say so, and describe what you find without guessing that it is
ISD Studio's. Version 1.0 had no project folders, and this page does not cover its data.

## Where things are

| Looking for | Place |
| --- | --- |
| Datasets: sequences, targets, groups, splits | `data/<number>-<name>.csv`, with the columns `id,sequence,target,group,split` |
| Result files that are kept in the project | `results/` |
| Records of agent sessions and jobs | `.isd/runs/<run id>/` |
| Experiments, and the list of their models, reports and metrics | `.isd/studio.sqlite3` |
| Everything else | files that a person or an agent put into the folder |

Not every place exists in every project.

- The CSV files in `data/` are copies that Studio wrote when a dataset was imported. Studio's
  records are in its database, so editing a copy does not change the dataset there. To change
  data, write a new file and have it imported.
- An empty or missing `results/` does not mean that there are no results. A file of an
  experiment can be outside the project folder; the database holds its path.
- A run folder has `run.json` (`kind` is `job` or `session`, then `operation`, `status`,
  `started`, `finished`), and can have `result.json`, logs and `events.jsonl`. Run IDs sort by
  when the run was recorded. The session that you are in may be one of them.

## Leave `.isd/` as it is

Only ISD Studio writes under `.isd/`. Read there freely. To query the database, open it
read-only, so that nothing can change it by accident. The tables and examples are in
[the project database](references/project-database.md), a path within this skill's folder, not
the project's.

## Jobs and models

If ISD Studio's own tools are available to you (for example `capabilities`, `job_status` and
`job_result`), they answer questions about models and jobs directly. Without them, read the
places above.

## Answering

Name the files that you read, by their paths in the project. Say what you did not look at.
When something is not where this page says, search the folder and report what is there.

# Local projects and imported datasets

Studio stores projects, imported records, experiments and artifact references in `workspace.sqlite3` under the platform application data directory. Set `ISD_STUDIO_DATA_DIR` to choose another directory. (In development, a [preview of the workspace service](workspace-preview.md) keeps them in project folders instead.) Each import snapshots the records, so the original file can move after import. Experiment artifacts refer to existing local files.

Create a project with `POST /workspace/projects` and `{"name":"Sequence project"}`. The response contains its integer `id`. List projects with `GET /workspace/projects`; reopen one with `GET /workspace/projects/{project_id}` to see its datasets and experiments.

## Import

Post to `/workspace/projects/{project_id}/datasets` with one of the following bodies.

```json
{"path":"/path/to/examples.fasta"}
```

```json
{"filename":"examples.csv","text":"id,sequence,target,group,split\ns1,ACGU,short,family-1,train\ns2,ACGUAA,long,family-2,test\n"}
```

FASTA accepts multiple lines per sequence and uses the first word of each header as the record ID. CSV and TSV use `id` and `sequence` by default. Optional columns are `target`, `group` and `split`. Supply `id_column`, `sequence_column`, `target_column`, `group_column` or `split_column` for alternate headers. Targets are stored as text so labels and numerical precision survive import. The sequence keeps its original case and symbols after whitespace removal. IDs must be unique within a dataset.

An unsuccessful import rolls back the entire dataset and identifies the source and record or line when available. Read records in input order using `GET /workspace/projects/{project_id}/datasets/{dataset_id}/records?offset=0&limit=100`.

## Experiments

Use `POST /workspace/projects/{project_id}/experiments` with `{"name":"Evaluation","dataset_id":1,"artifacts":[{"name":"Scores","path":"/path/to/scores.json"}]}` to register local outputs against their input dataset. The response includes the experiment and artifact IDs. Reopen the project to find the linked outputs.

For frozen-probe training, see [held-out splits and probes](bench-probes.md).

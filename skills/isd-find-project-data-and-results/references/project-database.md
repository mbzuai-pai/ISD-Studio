# The project database

`.isd/studio.sqlite3` is a SQLite database. Open it read-only. While Studio is running, a
query sees what Studio has committed so far.

## Tables for finding things

| Table | Columns |
| --- | --- |
| `datasets` | `id`, `name`, `source`, `version`, `file`, `created` |
| `records` | `dataset_id`, `position`, `id`, `sequence`, `target`, `group`, `split` |
| `experiments` | `id`, `dataset_id`, `name`, `created` |
| `artifacts` | `id`, `experiment_id`, `name`, `kind`, `path`, `storage`, `state`, `hash`, `created` |

`datasets.file` is the CSV copy, relative to the project folder. In `artifacts`, `storage` is
`project` when `path` is relative to the project folder and `external` when it is a full path
elsewhere; `state` is `present` or `missing`. `group` is a word of SQL: write it as
`"group"`.

The database has other tables that Studio uses for itself.

## Reading it

With Python, from the project folder:

```python
import pathlib
import sqlite3

uri = pathlib.Path(".isd/studio.sqlite3").resolve().as_uri() + "?mode=ro"
db = sqlite3.connect(uri, uri=True)
for row in db.execute("SELECT id, name, file, created FROM datasets ORDER BY id"):
    print(row)
for row in db.execute(
    "SELECT e.name, a.kind, a.name, a.storage, a.state, a.path "
    "FROM artifacts a JOIN experiments e ON e.id = a.experiment_id ORDER BY a.id"
):
    print(row)
db.close()
```

With the `sqlite3` program:

```sh
sqlite3 -readonly .isd/studio.sqlite3 "SELECT id, name, file FROM datasets"
```

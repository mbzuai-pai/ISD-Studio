# Workspace protocol details

Companion to [ADR 0003](../adr/0003-workspace-protocol.md). The rules and tables here are part of that decision: changing one takes a new ADR, as changing the ADR does. Section numbers refer to the ADR.

## What v1.0 does today (Context)

| Area | v1.0 | Consequence for v2.0 |
|---|---|---|
| Projects | A row in `workspace.sqlite3` in the Studio data directory: integer `id`, `name`. No folder, rename or delete. | An agent has no project directory. |
| Datasets | An import snapshots the records into that database. `source` is the absolute path of a path import or the file name of a text import; the desktop and the SDK send text. No route changes or deletes a dataset. Record IDs are any non-empty string, unique within a dataset. | Datasets are immutable, so a hash pins them; `bench.dataset_fingerprint` already computes one, independent of row order. |
| Experiments, artifacts | An experiment names a dataset and lists artifacts with `name`, `kind` and an absolute `path`. Probe training and comparisons write under `artifacts/<project id>/` in the data directory (kinds `probe`, `report-*`); `POST …/experiments` registers any existing file as kind `file`. | Artifact files can be anywhere and carry no hash. |
| Jobs | A separate `jobs.sqlite3`, one worker per service, integer IDs for the whole data directory, a nullable `project_id` that only training checks against the projects. A job keeps parameters, status, progress, a message, and a result or error; a failed worker leaves the last 2,000 characters of its error output. Only the runtime that submitted a job can cancel it. Several services can share one data directory and its queue. | Job IDs are not project-scoped; results live only in the queue; there are no logs. |
| Identifiers | Integer keys; the Tauri `scientific_request` command passes only named actions and numeric IDs. Models have IDs (`10M-Alpha`) and Hugging Face revisions; SAEs a name, a dictionary `revision` and a `backbone_revision`; features are integers. | No reference syntax; few versions. |
| Change notification | None. The desktop polls each queued or running job every 650 ms, reloads the project when a training or comparison job succeeds, and keeps the chosen project and dataset in `localStorage`. | No revision log. |
| Transport | Loopback FastAPI with a per-launch secret on every route except `/health`, written to the service record `run/service-PORT.json` whoever started the service. Uvicorn runs with `ws="none"`, and the secret check closes every WebSocket. The window never holds the secret; the Rust shell makes requests for it. | A change stream must be plain HTTP through the shell. The secret does not identify the person. |
| MCP | `isd-studio-mcp` (`isd-runtime mcp` in the desktop) over stdio, bound at launch to one project ID, an existing export directory and grants from `predict`, `interpret`, `train`, `export`. Tools: `capabilities`, `job_status`, `job_result`, `predict`, `interpret`, `train`, `export_result`; ungranted ones are absent. It authenticates by reading the service record. | A static allowlist; nothing can ask the person. |
| Types | The frontend's types in `science.ts` are hand-written and have drifted: `Experiment.dataset_id` is nullable there and `NOT NULL` in the database; `Row.target` allows numbers, the service returns text. | Three consumers need one schema. |

The v1 threat model ([local interfaces](../development/local-interfaces.md#service-secret-and-threat-model)) also applies: the secret keeps out programs that cannot read the person's files, not an agent that runs commands as the person. Codex and Claude Code can.

## Reference spelling and validity (section 1)

- **Canonical spelling.** Percent-encode, with uppercase hex, exactly the characters outside RFC 3986's unreserved set, and write a segment that is `.` or `..` as `%2E` or `%2E%2E`. UUIDs are lowercase. There is no Unicode normalization, since record IDs are arbitrary strings, and file paths keep their on-disk spelling. The rule applies within each ID component (a record ID, a file path, a chain ID); the grammar's own delimiters stay literal. Studio stores and compares only canonical spellings of the references it understands. A reference it reads as unknown, which a newer Studio wrote, it keeps exactly as written.
- **Parsing.** Parsers never remove dot segments, so neither uses the WHATWG `URL` parser, which treats `.`, `..`, `%2e` and `%2e%2e` alike. Python and TypeScript each have one parser, and every case here is a shared test vector in `tests/fixtures/workspace-protocol/`.
- **Regions.** 1 ≤ start ≤ end ≤ the sequence length; one nucleotide is `35-35`.
- **Files.** A file reference must name a path inside the folder after symlinks are resolved and must contain no `..` segment; otherwise it is `invalid`.
- **Models and SAEs.** A model's ID is v1's model name, a key of `MODELS` such as `160M-Beta`, never v1's `model_id` field, which is the Hugging Face repository. An SAE's ID is v1's dictionary name, a key of `DICTIONARIES` such as `RiboLoop-SAE-160M16X-Coda`. So when a reference is created, a model's or an SAE's ID holds no `/` or `\` and is not `.` or `..`.
- **Additions within protocol 1.** A later issue may add a kind, a nesting under a kind or a version form. An older Studio keeps such a reference as written and resolves it as `unresolved`, but only if it is spelled as protocol 1 spells references:
  - a kind is a lowercase letter followed by lowercase letters, digits, `-` and `_`;
  - an ID is not empty, is written with unreserved characters and escapes, and decodes as UTF-8 with no NUL (only a residue's delimiter colon is written literally);
  - a version is not empty, is written with unreserved characters, escapes and `:`, and decodes as UTF-8 with no NUL;
  - a reference has no query, or `?v=` followed by its version;
  - a `file` segment, wherever it stands, is a relative path written with `/` only: it does not begin with `/` or a drive (`C:`), holds no backslash, and has no empty, `.` or `..` part.

  Anything else makes an older reader refuse the whole message that carries it, so it needs protocol 2.

## Mention forms (section 1; B08)

Forms are tried in this order. When a mention matches several resources, every match is returned and the person picks.

| Typed | Matches |
|---|---|
| `@Dataset-7`, `@Experiment-004`, `@Job-12`, `@Artifact-31` | A kind and integer ID. A `<Kind>-<digits>` name is reserved and can never be a label. |
| `@Figure-2`, `@Selected-Cluster` | A label. Any resource can carry one label, unique in the project (`workspace.label`). Labelling the current selection freezes it. |
| `@RNA-001`, `@RNA-001:35-52` | A record ID in the project's datasets, then a region of it, checked against the sequence length. A record ID that contains `:` (`@chr1:100-200`) matches both as an ID and as a region of `chr1`, and both are returned. Record IDs with spaces can be chosen only as chips. |
| `@RNA-001:35` | One position of a record: the region `35-35`, checked like any other. A record ID that reads so matches too, as with `35-52`. |
| `@RNA-001:35..52`, `@RNA-001:35–52` | The stretch `35-52`, parted by two dots, as in GenBank, or by an en dash, as a range is shown; the reference is spelled `region/35-52`. A record ID that reads so matches too. Half typed (`35..`, `35–`) they are what `35-` is; a single point behind a position, which may end a sentence, begins nothing. |
| `@tRNA-controls/RNA-001`, `@tRNA-controls/RNA-001:35-52` | A record of one dataset, and a region of it. The dataset goes by its label, its name or its `Dataset-<number>`, compared as labels are. A record ID or a file path that contains `/` matches as well: every match is returned, the exact whole ID first. |
| `@analysis.py`, `@figures/fig2.svg` | A project-relative path, or a file name that is unique in the folder. |
| `@160M-Beta`, `@RiboLoop-Beta-160M` | An installed model, by v1 ID or by the plan's name, which is an alias. URIs always use the v1 ID. |
| `@SAE-Feature-14647` | A feature of the SAE in the focused view; otherwise the person picks the SAE. |
| `@Dataset` | The dataset of the focused view; otherwise the person picks one. |
| `@selection` | The current selection, frozen when the person starts a draft or pins the chip, and otherwise when the person presses Send. Until it is sent or labelled, a frozen selection resolves, and is listed, only for the person (ADR section 5). |

While a mention is still being typed, `workspace.resolve` with `complete` matches the beginning of these forms ("Completing a mention", under "Resolving, getting and listing").

## Structures (section 6; B05, B09, D04)

- **Residues.** `…/residue/<chain>:<from>-<to>` addresses a 3D structure file (`.pdb`, `.mmcif`, or a `.cif` file that has an `_atom_site` loop, since small-molecule CIF files share the extension) or its artifact. `<chain>` is the author chain ID (`auth_asym_id`, the chain column of a PDB file) in the canonical spelling. A blank chain ID is written as nothing before the `:` (`…/residue/:12-30`). The `:` after the chain is a delimiter, so a `:` inside a chain ID is written `%3A`. `<from>` and `<to>` are author residue numbers (`auth_seq_id`), each with an optional insertion code (`52A`), and may be negative (`A:-3--1`). Each end matches `-?[0-9]+[A-Za-z]?`, so the form is unambiguous. The range is inclusive and follows the chain's order in the file, since insertion codes break numeric order; one residue is `A:52-52`. Both ends must exist in the chain, or the reference is `invalid`. Author numbering is used because people read and type it, as with regions. A multi-model file is addressed in its first model (open question 1). The first model is the first in file order. A file with several entries (a FASTA or `.dbn` file with several sequences, a CT file with several structures) is likewise addressed in its first entry.
- **Of a record.** `artifacts.register` and `artifacts.update` accept `of`, a pinned record reference, and `positions`, a list of runs `{"chain", "from", "to", "start"}` that map consecutive residues to consecutive record positions from `start`. The link and the map are part of the artifact's metadata version. Studio can propose a map by aligning each chain's sequence to the record's; it is stored only when a caller sends it back.
- **Translation.** Given a `region` or `pair` of a record and a structure of that record, `workspace.resolve` returns the matching `residue` ranges, split where the map has gaps, and the reverse. Positions and residues without a counterpart (residues absent from the model, extra residues, and record positions the map does not cover) are listed, never guessed. A modified residue maps like any other and is reported as modified; a proposed map aligns it by its parent nucleotide (`MODRES`, `_pdbx_struct_mod_residue`). A translation result carries the metadata version of the map it used, so a translated selection can be derived again after the map is corrected. The interface uses this to show one selection in the sequence tracks, the 2D drawing and the 3D model.
- **Secondary structure.** A dot-bracket string (a `.dbn` file or a dataset column), a CT file or a BPSEQ file. A structure column is named at import (`structure_column`, beside `target_column`), kept per record and checked against the sequence length; v1 drops other columns. `bench.dataset_fingerprint` keeps v1's five fields, so training checks still match. A dataset with a structure column has as its version a fingerprint that also covers that column. Registered *of* a record, a secondary structure must have the record's length, or carry a position map whose runs omit `chain`. On its own it is addressed by its own positions, as in `…/file/fold.ct/region/12-20`; in a CT file these are its index column, not its natural-numbering column. `pair/<i>-<j>` names two positions, 1 ≤ i < j ≤ the length, whether or not a given structure pairs them. A dot-bracket string accepts the bracket pairs `()`, `[]`, `{}` and `<>` and the letter pairs `Aa`, `Bb` and so on (upper case opens); `.` is unpaired, and so are `-` and `,` where the file's format defines them. Any other character is `invalid`.
- **View state.** When a figure is exported from a viewer, `artifacts.create` stores `view_state` in the artifact's metadata: the viewer's name and version, the pinned source reference, and the viewer's own state (representation, colour-by, camera, the selection shown), which the protocol does not interpret. `view_state` names no data location and has a size cap (open question 2): the viewer loads data only from the pinned source and ignores any location in its own state. The viewer can reopen the source as it was exported.

## Figures (section 6; D04)

`GET /workspace/projects/{project}/figure?ref=<reference>` is what the figure viewer needs of a figure file, and needs the rights of `workspace.get`. It is a read like the structure one ("Resolving, getting and listing"): `ref` is an artifact, its file is read the same way, and `lineage`, `rev`, the pinned `ref`, `state` and `notes` say the same. The answer has no `kind`; beside those it has `media_type` (`image/png`, `image/jpeg` or `image/svg+xml`), `width`, `height` and `data`, the file's bytes in base64, unchanged. It is closed to session tokens.

- **Formats.** `.png`, `.jpg`, `.jpeg` and `.svg`, and the content has to be what the suffix says. PDF, GIF, WebP and TIFF are refused for now.
- **Size.** `width` and `height` are the pixels of a PNG or JPEG, from its header, turned where an Exif orientation makes a window show the width as the height; for an SVG they are null. A JPEG with two frame headers before its picture is refused, since a window may draw the size of the second. No picture is decoded in the service.
- **SVG.** XML whose root element is `svg` in the SVG namespace, which has to end within the first 1 MiB. An SVG that is gzipped, is written in a text encoding that is not read here, or has a DOCTYPE with declarations of its own (entities among them) is refused. Nothing in the file is trusted: a reader shows it as an image and never makes it part of its page.
- **`<use>`, `<marker>` and `<mask>`.** An SVG that has one of them is read to its end. It is refused if it would draw more than four times the elements that stand in it and 500,000 more, counting each as often as the uses draw it and a masked shape as 25; if more than 20 uses lie inside one another; if a use, a marker or a mask leads back to itself; if a marker draws markers; if more than 3 masks lie inside one another; or if it has a use and changes an `href` by animation. A link by which a marker or mask names itself is left out where it stands directly in it, with no element that has an id in between, as a window leaves it, unless markers or masks with different ids have that name. Where a link may mean several elements, the largest counts. An SVG that was made to be slow to draw can still hold up the window: that is accepted.
- **Limits.** 32 MiB a file, 100 million pixels for a PNG or JPEG, 10,000 segments before a JPEG's picture, and, in an SVG that is read to its end, 10,000 levels of elements inside one another, 10,000 attributes for a start tag that is longer than 128 KiB, 1,048,576 characters for an id, a link or a style, 500,000 different names that links give, and 8 that a marker and the elements around it link to.

## Tables (section 6; D04)

`GET /workspace/projects/{project}/table?ref=<reference>&from=<n>&limit=<n>&sort=<column>&down=1&find=<text>&row=<n>&whole=1&places=<rows>` is one page of the CSV or TSV file of an artifact, and needs the rights of `workspace.get`. It is a read like the figure one: `ref` is an artifact, its file is opened the same way, and `lineage`, `rev`, the pinned `ref`, `state` and `notes` say the same. Beside those it answers `columns`, `rows_in_file`, `decimal` (`,` where the file may write `1,5` as a number, as one that is parted by semicolons does, and `.` otherwise), `total` (the rows that `find` left), `from`, `at`, `places` and `rows`, each with `row`, `cells` and, where cells were cut, `cut`. `from` is a place from 0 among the `total`, `limit` 1 to 10,000 (200 by default), `sort` a column from 0, and `find` up to 200 characters. With `row`, a `row` number given in place of `from`, the answer is the page in which that row stands: `from` is the largest multiple of `limit` at or before it, and `at` its place among the `total`. Where it is not among them, the answer is the first page and `at` is null, as it is without `row`. `places`, the numbers of up to 500 rows with commas between them, asks the same of many at once and changes nothing else: the answer's `places` has for each, in that order, its place among the `total` or null, and is null without it. `from`, `at` and each of `places` count from 0. The `rows` of an answer follow one another without a gap from `from` on, each has one cell for every column, and there is never none while `from` is below `total`. It is closed to session tokens. Parquet and Excel files are not read yet.

- **Text.** A `.tsv` is parted by tabs; a `.csv` by commas, or by semicolons or tabs where its first row has more of them than commas, what stands in quotes aside; by semicolons, too, where what they part in that row is numbers alone and more than one (a file with no names that writes `1,5`). A first line that is `sep=` and one of `,` `;` `|` or a tab, as Excel reads it, says the separator of either and is no row. Quoting is that of RFC 4180, line breaks in quotes included. The file is UTF-8, or else it is read as Windows-1252 and a note says so; UTF-16 and files with NUL bytes are refused. A cell is its text as written, without the quotes.
- **Columns.** The first line names them, unless every cell in it is a number. Lines at the beginning that start with `#` are comments, but the last of them names the columns where it has more than one cell and as many as the line under it, unless that line has no number and lacks no value (its first cell aside) and the next one has a number: then that line is the names. Each column has `name`, `kind` (`number` or `text`) and `longest`, the characters of its longest cell in the whole file, the name aside.
- **Rows.** `row` is what a `row` reference counts: the data rows from 1 in the order of the file, whatever `sort` and `find` say. A `sep=` line, comment lines at the beginning, the line of names and empty lines are not counted, and a row with line breaks in quotes is one row. A short row is filled up with empty cells; longer ones add columns with no name, and a note names the first.
- **Order.** A column is a `number` where, in the first 10,000 rows, every cell that is not empty or `NA`, `NaN`, `nan`, `null`, `None`, `-` or `.` reads as a number (`inf` too, and `1,5` in a file parted by semicolons). Sorting puts numbers by value, then text as a person sorts it (RNA-2 before RNA-10, capitals beside small letters; by its first 2,000 characters), then the cells with nothing, in both directions. Equal rows keep the order of the file.
- **Find.** The rows in which one cell has the text, capitals or not: both are compared in small letters, as the window does it, and the micro sign as the Greek mu, which looks the same (so `strasse` does not find "Straße", which the window could not mark). In a `text` column that is the cell as written; a text of three letters or more, all of them A, C, G, T, U or N, takes T and U for the same there. A `number` column is searched by what the window shows, and by how the file writes a cell from its beginning, with its sign or without (so `50964.9` finds 50964.963, which is shown as 50965.0), never by digits in the middle that are not shown. What is shown: a decimal of more than six digits is rounded, as the window's `shortened` does it (to six digits, no digit before the point lost, with an exponent below 0.0001), and every other cell as it is written, as is a cell of more than 2,000 characters. Such a column's cell is also found where `find`, spaces aside, is a number with a point or an exponent, or of three digits or more, and the cell's value, rounded to as many significant digits as were typed (sign, leading zeros and exponent not counted), is that number; a zero has no such digits and is found as text alone, and a file parted by semicolons may have the comma for its point. Rounding is the window's: of the binary number that a computer holds, a half away from zero. So `1.3e-5` finds 1.25e-5, 1.349e-5 and also 1.35e-5, which is held a little under what is written, and `1.4e-5` does not find it.
- **Limits.** 128 MiB, 5 million rows and 5,000 columns a file. A page has at most 200,000 cells and about 8 MiB of text: then it has fewer rows than asked for, but never none, and it can end before the row that `row` asked for. A cell, or a name, of more than 2,000 characters is cut there. With `whole=1`, which a copy needs, cells are not cut; only where one row is more than 8 MiB by itself are its longest cells cut, as far as needed, and named in `cut`.
- **Cost.** The file is read whole the first time, and again for each new order or search, in a thread of the service, which is not yet the subprocess of section 6. A page then reads only its own rows. A search for a number looks at a row cell by cell only where the row has the first digits that were typed, points left out, as rounding or an exponent can leave them, or has a number of the few that this does not tell about (15 digits or more before the point, or below 1e-300); where the digits tell nothing, as for `0.5` or `100`, every cell is looked at, which takes longest. One step over millions of rows or bytes holds Python's lock and stops every other request, so sorting, looking up and checksums are done in parts. The service remembers where the rows of the last four files stand, of no more than 5 million rows together, and the last four orders of each, knowing a file again by its device, inode, size and times; a changed file is read anew, and its new hash is in `ref`.

## Text (section 6; D04)

`GET /workspace/projects/{project}/text?ref=<reference>&from=<n>&limit=<n>&find=<text>&whole=1` is some lines of the file of an artifact, whatever its name: a script, the log of a run, a report, or a sequence or structure file that no other viewer reads. It needs the rights of `workspace.get` and is a read like the table one: `ref` is an artifact, its file is opened the same way, `lineage`, `rev`, the pinned `ref`, `state` and `notes` say the same, and it is closed to session tokens. Beside those it answers `lines_in_file`, `longest`, `from`, `lines` (each with `text` and, where it was cut, `cut`), `found` and `found_total`. `from` is a line from 0 and `limit` 1 to 10,000 (500 by default). The `lines` of an answer follow one another from `from` on, and there is never none while `from` is below `lines_in_file`. `longest` is the letters of the longest line of the file as it is shown, no more than 2,000.

- **What is text.** Not what its name ends in, but a file with no NUL byte in it; any other is refused as not text. UTF-8, with or without its mark, or else it is read as Windows-1252 and a note says so; UTF-16 with its mark is refused. A file that is UTF-8 but for a letter cut in two at its beginning or its end, as `tail -c`, `split -b` or a stopped writer leave one, is UTF-8 too, where a whole letter beyond ASCII says so; the half letter shows as U+FFFD.
- **Lines** end with LF or CRLF. A CR alone ends a line only in a file that has no LF. An empty file has no line, a last line without an end is one, and an end at the very end begins none.
- **What a terminal overwrites.** A line with CRs inside, as a progress bar writes one, is shown as its last state that is not empty (blanks alone count as empty). Terminal sequences are left out: `ESC [ …`, `ESC ] …` and the short ones such as `ESC ( B`; none goes over the end of a line. Those that go to the beginning of the line, `ESC [ G`, `ESC [ 0 G` and `ESC [ 1 G`, as a spinner writes them, count as a CR in a file with LF; a backspace stays. `lines`, `find` and `longest` are all of what is shown, with `whole` too. One note says that terminal sequences were left out, and another that of lines written over only the last state is shown, each only where it is so.
- **A file that is being written**, as the log of a running job is, is answered as it was when it was opened: where it is longer after the read, its first bytes are read a second time, and being the same, they are the version of the answer. A change of any other kind begins the read again. A file that is written over with a longer one between its opening and the first read cannot be told from one that was added to: the answer is the beginning of the new one. A `ref` that names a version that is remembered is answered from that memory while the file is the same one and longer than the version, so that a person reads on in what they opened. Every piece that is read is checked, and the last piece of such a version in any case, since a run that is started again over its log may write the same first lines and other ones behind them; where one differs the file is read anew. `more` is true, and left out otherwise, where the file has more bytes than the version: the window can offer to read on, which is a request without the version. `state` is `stale` where `ref` names the version of the answer and `more` is true, an older version whose bytes are there (ADR 0003). A file that has grown past 128 MiB is refused, whatever version is asked.
- **Find.** `find`, up to 200 characters, leaves `lines` as they are: `found` has the numbers, from 0, of the lines of the file that have it, the first 10,000 of them, and `found_total` how many there are; both are null without it. Capitals and the two signs for a millionth are the same, as in a table's; T and U are not, for this is text.
- **Limits.** 128 MiB a file. A line of more than 2,000 characters is cut there. An answer has at most 8 MiB of text: then it has fewer lines than asked for. With `whole=1`, which a copy needs, a line is cut only where it is more than 8 MiB by itself.
- **Cost.** The file is read whole the first time, in a thread of the service. What is remembered of it is where its pieces of whole lines, of about 64 KiB, begin, with each one's first line and checksum, and the last four searches; no text. A page reads the pieces that hold its lines, and a search reads them all, one at a time. A line longer than a piece is gone through in steps, so that a file of millions of CRs or blanks does not hold the service's other requests up. The last four reads of files are remembered, each known again by the device, inode, size and times of the file; a changed file is read anew, and its new hash is in `ref`.

## Run record (section 6)

`.isd/runs/<run id>/run.json`:

```jsonc
{
  "id": "01JF6…", "kind": "job",           // job | session
  "replayable": true,                       // true only for kind job
  "actor": {"kind": "agent", "session": "…"},
  "job": 12, "operation": "models.train_probe", "status": "succeeded",
  "progress": 1.0, "message": "",           // as the job ended
  "started": "…", "finished": "…",
  "inputs":  [{"uri": "isd://6f1e…/dataset/7?v=sha256:5f1a…"}],
  "models":  [{"uri": "isd:model/10M-Alpha?v=<commit>", "runtime_revision": "…"}],
  "config":  {"parameters": {…}, "device": "cpu", "seed": 42, "studio": "2.0.0"},
  "code":    [{"uri": "…/file/analysis%2Fprobe.py?v=sha256:…"}],
  "result":  "result.json",                 // large outputs under results/
  "logs":    ["stdout.txt", "stderr.txt"],
  "events":  null,                          // "events.jsonl" for kind session
  "outputs": [{"uri": "…/artifact/31?v=sha256:…"}]
}
```

## Migration of v1.0 projects (section 2)

Each project is built in a temporary folder beside its target and renamed into place, and its registry row is written last, so an interrupted migration is simply redone. Migration refuses to start while a v1 service runs on the same data directory (a live service record without v2's marker), because a job that finishes there would write tables v2 no longer reads. For each project it copies, never moves:

1. The folder is named after the project, with path separators, `:`, control and Windows-invalid characters replaced, Windows reserved names avoided and ` (<id>)` added on collision. `project.json` gets a new UUID, this installation and `legacy_id`.
2. Datasets and records go to `studio.sqlite3` with their IDs, and each dataset is also written to `data/<id>-<name>.csv` with the v1 columns. Its fingerprint is its version.
3. Experiments and artifacts keep their IDs. Files under `artifacts/<project id>/` are copied to `results/`, `comparison-*` folders with their structure, since their `report.md` links `figure.svg` relatively. Artifacts registered elsewhere stay in place, marked `external`, with their hash; missing or unreadable files are marked `missing` rather than failing the migration.
4. Each v1 job of the project gets a run holding its parameters and result. Jobs with no project, or naming a project that does not exist, stay in the queue without a run.
5. Revision 1, by Studio, records the migration.

What stays behind: the data-directory copies of probes and reports remain, and v1 job results keep pointing at them. v1's other tables are not changed, so v1.0 can still open the data directory. It will list projects created in v2.0, through the shared `projects` table, without datasets; it will not see v2.0 changes; and anything it creates after migration is never imported.

## Error codes and HTTP statuses (section 3)

| Result | Meaning | HTTP status |
|---|---|---|
| `applied` | the command took effect | 200; 201 when it created a resource |
| `pending_approval` | `authorize` asked; follow it with `workspace_command` or the stream | 202 |
| `replayed` | a retry of a known command ID | the status of the original result |
| `invalid` | bad arguments, unknown operation, an unpinned target, a reused ID with a different body, a reference outside the folder | 422 |
| `not_found` | a reference is `unresolved` (ADR section 1) | 404 |
| `stale` | a pinned target's version, `absent` included, differs from the one computed at apply time | 409 |
| `gone` | the source version of `artifacts.restore` is no longer kept | 410 |
| `conflict` | a path or label is taken | 409 |
| `not_owner` | another service owns the project, and the write is not a v1 route, came with a session token, or the owner cannot be reached; the message names its port and process | 409 |
| `denied` | refused by policy, including `ask` where the command cannot wait for the person (a v1 route, an external session, a headless service), and a decision, grant change, `follow`, `dismiss` (hiding a mark or showing it again) or `freeze` sent without the desktop secret | 403 |
| `expired` | a pending command voided because the person stopped the turn that asked, its session ended, or the service restarted | reported on the stream and by `workspace_command` |
| `unavailable` | the service cannot act now (shutting down, unreadable files) | 503 |

## Reading changes (section 4)

`GET /workspace/projects/{project}/changes?after=<rev>&lineage=<lineage>&wait=<seconds>` answers with `{protocol, lineage, rev, revisions, reset, state}`.

- `revisions` are those after `after`, oldest first, at most 500. `rev` is the log's latest, so a client that has not reached it asks again at once.
- The answer comes at once when there is something after `after`. Otherwise it comes when the next revision is committed, or after `wait` seconds: at most 25, a larger value being cut to that, and none when `wait` is left out. An empty `revisions` is not an error.
- `reset` says that the client's place is not in this log: the `lineage` it sent is not the project's, or `after` is past the latest revision. The client reads the project again and goes on from the `rev` and `lineage` of the answer.
- `lineage` goes with every `after` above 0, and only `after=0` may be sent without it: a restored backup or a copied folder starts a new lineage, whose numbers can reach those a client already has. Without it the request is refused (422).
- The next `after` is the `rev` of the last revision received, and the next `lineage` is the answer's. After a `reset` both are the answer's own `rev` and `lineage`.
- A service that does not own the project hears nothing of the owner's commits, so while a client waits there it looks once a second.
- A wait ends with 404 when the project is forgotten: at once when the owner that serves the wait forgot it, and within a second when the service only reads the project. It ends with 503 when the owner closes the project. An owner that another service's forgetting passes by notices at the next request.
- A service that stops answers its waiting clients first, with what it has.
- With `state_after=<state_rev>`, the answer also comes when what the reader sees of the state changes. `state` is the state when its counter is other than `state_after`, or when a change of grants during the wait altered what the reader sees; otherwise it is null. A change that the reader does not see does not end a wait (below). `after` may be left out, and no revisions are sent then. `lineage` goes with a `state_after` above 0 as with `after`, and one past the counter is a `reset`.

`GET /workspace/projects/{project}/events?after=<rev>&lineage=<lineage>` is the same log as server-sent events: the revisions after `after`, one `state` event, then each revision as it is committed and the state each time it changes.

- A revision is `event: revision` with `id: <rev>` and the revision as its data. Nothing else carries an `id`, because a client that connects again is sent on from the last one.
- A signal is `event: signal` with `{kind, actor, refs}`: `kind` is `highlight`, or `focus_request` for a `focus` that was not applied. Only the person and `local` are sent signals. None is kept or sent again, and a long-poll gets none. A client that does not take them is left the newest 100.
- `lineage` goes on every one of these URLs, with `after=0` too. A browser that loses the connection asks for the same URL again and adds `Last-Event-ID`, which wins over `after`. Without the lineage in the URL, that first reconnect would be refused; with it, a restore since the connection was made is told.
- `reset` is `event: reset`, with the body that `changes` answers, so the client can open the next stream from its `rev` and `lineage`. The stream then ends. It says `retry: 5000`, so that a client that does not read the event does not connect again in a tight loop; it gets `reset` again each time, and no revision of the new log.
- A heartbeat is a comment, sent every 15 seconds. At each, an owner looks whether its database was replaced under it, as it does at every request, so a backup restored while the stream is open ends it with `reset`.
- The stream also ends when the project is forgotten or closed, when it cannot be read, and when the service stops. A client that connects again is told by the status of a forgotten project (404) and of one that cannot be read (503), since no stream begins before its first page has been read. A project that was only closed is opened again.

## Reading the state (section 5)

`GET /workspace/projects/{project}/state` answers with the `WorkspaceState`, from one moment with its `rev`. The `state` event and `state_after` give the same.

- It names its `lineage`, which the ADR's example leaves out: `rev` and `state_rev` are numbers of one log, and a restored project can count to them again.
- Each key is a row of its own in the store. A key with no row is empty.
- What a client sees of it is one function, `workspace/visibility.py`. The person, `local` and the service see all of it. An agent session sees the tabs it opened itself; the person's `focus`, tabs and `selection` with `workspace.view` only; and never a tab that another actor opened and the person has not visited. Marks and the follow switches are not the view, and every reader sees them.
- A field a session may not see is empty, not absent, and `state_rev` counts the whole state: it moves for a change that the session does not see.
- **Such a change is not delivered.** When a person is at work is part of what they take back with `workspace.view`, so the stream sends a `state` event, and a waiting long-poll is answered, only when what the reader sees has changed: the filtered state apart from `state_rev` and `rev`. A stream's first `state` event is always sent. A withdrawn or new grant reaches a stream, and a waiting long-poll, only where it changes what the reader sees.
- **What still shows.** `state_rev` counts for all readers alike, so the next state a session gets says how many changes there were since the last. A long-poll that waited is answered with the counter as it is when its wait ends, at most 25 seconds after a hidden change, and one that comes with an older `state_after` is answered at once: a session that asks learns that something changed, not what.
- The grant is asked before and after every read of the state, and both answers must be yes. A service that changes one wakes its open streams; elsewhere they take it up at their next delivery or heartbeat (ADR 0006, section 8).
- After a change of grants the same `state_rev` can come again, with other fields. A client takes each state it is sent and does not skip one for a number it has seen. A long-poll that was not waiting when a grant changed learns of it with the next change of state; `GET …/state` has it at once.

## Setting the view (section 5)

The operations that only set the view answer with an `effect`, and none of them leaves a row in `commands` (ADR 0012).

| Operation | References | Arguments | `effect` |
| --- | --- | --- | --- |
| `workspace.open` | one | `viewer`, left out for the one the window picks | `opened` |
| `workspace.close` | one | none | `closed` |
| `workspace.focus` | one | none | `shown` for the person; for anyone else `shown` or `asked`, and null for an agent session without `workspace.view` |
| `workspace.follow` | none | `session`, a session's ID or null to follow none; `paused`; at least one of the two | `set` |
| `workspace.highlight` | 1 to 100 | none | `highlighted` |
| `workspace.select` | one, the source | `items`, `shape`, `summary` | `selected` for the person, who clears the selection with neither `items` nor `shape`; `marked` for anyone else |
| `workspace.dismiss` | one, a mark | `dismissed`, false to show the mark again | `set` |
| `workspace.freeze` | one, the source | as `select` | `frozen` |

- A selection holds at most 1,000 `items`, and its `shape` at most 5,000 entries of `coords` on at most 4 axes; `summary` is one line of at most 120 characters that can all be seen. The source and the resources of the items are looked for, what is inside them is not, so a chain's name there has at most 64 characters.
- A mark lists items and has no shape. It is on the resource of its source: each session, and `local`, has at most one there. The standing marks of one of them hold at most 1,000 `items` in all. A mark that was replaced or dismissed still resolves.
- A copy of a project folder keeps the tabs, the selection and the marks, under its own UUID. It has none of the original's sessions, so those have ended there: Follow is off in it, and a command that waited for the person is rejected as `expired`.
- A region, a row or another part of a resource has no tab of its own: `open` and `focus` open the resource's tab at that part, and `close` closes the tab.
- A `focus` that is shown opens the person's tab and sets `focus`; `focus_by` is the session that it was shown for, and null where the person set it. The person's `close` of that tab clears both.
- Follow keeps one tab of its own, `follow_tab`, named as that tab's `ref`. Where a `focus` shown for a session gives the person a new tab, it takes the place of the last one Follow gave, which goes; a resource that the person has a tab for uses that tab. Follow's tab becomes the person's when they bring it to the front, open it or change its viewer or version, select in it, or hide or show again a mark in it; when a pause arrives while it is the focused tab, since their keyboard is then in it; and when they turn Follow off or to another session. A pause while another tab is focused, the end of a pause and a select of nothing change none of this. `follow_tab` is sent to the person and `local` only (ADR 0015).

## Resolving, getting and listing (section 1)

`GET /workspace/projects/{project}/resolve?q=<reference or mention>` answers with `{lineage, rev, matches}`, each match a `{ref, state}`: one for a reference, any number for a mention. `GET /workspace/projects/{project}/resource?ref=<reference>` is `workspace.get`: `{lineage, rev, ref, state, label, info}`, where `info` is the dataset, record, experiment, artifact, mark or selection, told apart by its `kind`. It answers 404 for what is `unresolved`, and for the project itself, which only resolves.

- **Pins.** A reference with no pin comes back pinned at the latest version, in the form that a command's target takes: a dataset's fingerprint, and an experiment's or an artifact's revision. A current pin is left as asked, so an artifact's content pin stays one. In `resource`, `ref` is always the latest, `state` is of the reference asked, and the rest is the latest whatever `state` says.
- **States.** Studio keeps no earlier version of these yet, so another pin than the latest is `gone`, with one exception. A label moves an experiment's and an artifact's revision, so that the second of two renames from one pin is refused; a pin from before a rename has lost nothing of what it named, and is `stale` where only the label has changed since. `resource` answers with the thing as it is. "Changed" here means the thing's details: whoever writes new bytes has to name the details too, or an older revision pin stays `current`. A restored backup starts a new lineage, so every revision pin of an experiment or artifact from before it reads `gone`, although the thing may be the same; a dataset's pin and a content pin stay `current`.
- **Read so far.** A dataset, its records and their regions and pairs, an experiment, an artifact, a mark, a selection and the project's own reference. A file, what is inside a file, a job, a run and the installation's resources are `unresolved`.
- **Marks and selections** have no pin. A mark reads for everyone, whether it stands or not, and `resource` gives with a resource the `marks` on it, those that the person hid included. `selection/current` reads for whoever sees the person's view, and a frozen selection for the person alone.
- **An artifact's file** is looked for, and not hashed: its `content` is what Studio last recorded. It is `missing` when the file is not there to be read. A path that `.isd/` names is followed only to a file inside the folder and outside `.isd/`, and an external file is looked at for the person and `local` only (ADR 0006, section 4).
- **For an agent session**, besides: an external artifact is `missing` and its `path` null, and a dataset's `source` is the file name alone.
- **Who.** `made_by`, `content_made_by` and a label's `set_by` are the recorded actor, revision and operation, and null where nothing is recorded. A version that the watcher saw appear is recorded and its maker is not known: its actor's kind is `unknown` (ADR 0003, section 8), which is not the same as null. A label whose setter is null counts as the person's, and to an agent so does one that `local` set (ADR 0008). `set_by` is who the log says set the label, which is not always whose it counts as: after an approved change of a label that was protected from its sender, it goes on counting as whose it was (ADR 0011).
- **Mentions** are exact, not prefixes. Every candidate is listed and none is picked: none, one or several. A record match names its dataset in `within`. A name Studio gave (`@Artifact-31`) comes first, and a record ID spelled like it after it. A label matches however its letters are cased, and a record ID every dataset that has it, both as an ID and as a region where it can be read as either. The forms of the table above that need the view or a model, and file paths, are not read yet.
- **Completing a mention.** The list that follows the typing is the same route with `complete=<n>`, 1 to 50: `q` is a mention that may be unfinished, and the answer is up to `n` of what it may become, best first. `more` says that there is more than this; without `complete` it is false and the mention is answered as above. A reference with `complete` is 422. A match is what `resolve` gives for that thing: the reference pinned the same way, its state, its label or name as `ref.label` and a record's dataset in `within`. A thing with a label is shown by it, also where its name is what matched.
  - With nothing typed (`@`): the labelled things, then the datasets, experiments and artifacts. No records, since there are thousands; `more` is true where the reader has any.
  - With text, in this order, each thing once, at its best place: what the mention names as it stands, so an exact name is first; for a region half typed, which is no stretch yet (`@RNA-001:`, `@RNA-001:35-`, or an end still below the start), the record itself, so that the list does not vanish; then what begins with the text: labels, the names of datasets, experiments and artifacts, the numbered names (`Dataset-7`, so also from `data` or `dataset-`; zeros before a number do not count) and record IDs; then the labels, names and record IDs in which a word begins with it. A word begins after `-`, `_`, `.`, `/`, `:` or a space.
  - Letters match in either case, as labels compare them, and accents count. `%`, `_`, `*`, `?`, `[` and `\` are plain characters. Only the first 2,000 characters of a name or an ID are folded so.
  - Things come newest first, by when they were made: what version 1.0 made has no time and comes last, and of one time a dataset comes before an experiment and that before an artifact, the higher ID first. Records come those of the newest dataset first, each dataset's in its own order.
  - A record is found for a region, whole or half typed, as it is without one: by the ID as it is written first, then by every other that differs from it in capitals, or in how an accent is written, those of the newest dataset first (`@rna-012:35` for `RNA-012`). Without `complete` an ID is compared as written.
  - A record ID with a space is found here, which is how it becomes a chip: alone, with a stretch like any other (`@Clone 7 of plate B:35-52`) or behind its dataset (`@tRNA-controls/Clone 7 of plate B`). Without `complete`, no form names such a record.
  - A space at the end of `q` counts for nothing, with `complete` and without.
  - A record behind its dataset (`@tRNA-controls/RNA-001`): the dataset is named in full, and any `/` may be what separates the two, since names and IDs hold `/` too. `tRNA-controls/` alone lists the first records of that dataset, and `tRNA-controls/RNA-0` those that begin so; a word further on in an ID does not count there. Among what begins with the text, these come after the things and before the IDs that begin with all of it.
  - `shared` on a match is true where the name it is shown by does not say which is meant, whether or not the other is listed: another dataset has a record of the same ID, compared as written, so that a list or a text has to name the dataset; or a dataset, experiment, artifact or labelled selection that the reader sees is shown by the same name, compared as names are here. Record IDs and such names count against each other too: a record is `shared` where its ID is a thing's name in any case, and a thing where a record's ID is written exactly as the thing's name. So do a region and an ID or a name that reads as the region can be written: `chr1:2-3`, `chr1:2–3` and `chr1:2..3` for the stretch from 2 to 3, and `chr1:12` too for the one position 12. The region is `shared` where a record has such an ID or a thing such a name, and that record or thing where there is such a region. It is looked for with `complete` alone; without it, it is false.
  - What `resolve` does not find for the reader is neither listed nor counted.
  - The database matches an ID as it is written (ASCII letters in either case) itself. An ID that is not ASCII Studio folds too, at most 20,000 behind a named dataset and 20,000 across all datasets, the newest dataset first. Where there are more, the others match only as written, and `more` is true, although nothing further may match.
  - A later word is looked for in the first 200 characters of a record ID only. An empty ID, which something else than Studio may write, is left out, as one with a NUL is: no reference holds it.
  - Completing needs SQLite's JSON functions, part of SQLite since 3.38. Where Python's SQLite has none, `complete` is 501 and says so, and a mention without it is answered as above.
  - Files, models, SAE features, `@Dataset` and `@selection` are not read yet, here or without `complete`.
- **What was meant.** `near=1`, sent with `complete`, asks what the person may have meant by a name that nothing has. It is off by default, since the list while somebody types does not need it, and without `complete` it is 422. The answer then has `near`: up to 5 matches, shaped like those in `matches` and none of them there, best first. It is filled only where nothing in `matches` is what was typed, by name or by label and without regard to capitals; the record of an unfinished stretch does not count. What differs only in accents, separators or zeros that lead a number is offered beside other matches too, so that `@RNA-13` lists `RNA-130` to `RNA-139` in `matches` and `RNA-013` in `near`. A name with slips is offered only where `matches` is empty or holds only the record of an unfinished stretch. It is found as follows:
  - A wrong offer is worse than none. These are one name, with no slip: capitals, accents and compatibility forms (`RNA-０１３`, `RNA-013`); every dash and every prime (`5’UTR`, `5'UTR`); zeros that lead a number, though not behind a decimal point (`RNA-13`, `RNA-013`); and separators, there or not (`S1`, `S-1`), which are a space, `_`, `.` and a `-` between two parts or with a space on both sides. Any other `-` is a sign (`CD4- cells`, `-Dox`, `1e-5`, `at -80`), and two numbers never run together (`1.2` is not `12`).
  - A slip is a letter left out, added or changed, or two neighbours swapped. A name of up to 3 characters, separators not counted, is forgiven none, one of 4 to 8 one, a longer one two (`riboswich`, `riboswitch`). No two slips stand side by side (`hyperoxia`, `hypoxia`; `ribozyme`, `ribosome`).
  - A part is what stands between separators, digits and signs, or what capitals begin (`plate|B`, `sg|RNA`). No slip is in its first letter (`spliced`, `unspliced`), no changed letter in a part of up to 5 (`Asp`, `Asn`), no letter left out or added unless the part has 5 letters or more in both names (`mRNA`, `miRNA`), and no slip at all in one spelled only with A, C, G, T, U or N (`AGC`, `TGC`) or in a Roman numeral (`PolII`, `PolIII`).
  - Nor is one in a number, a sign, a Greek letter, a character that counts (`甲`, `二`) or the letter that touches a number (`HOXA1`, `HOXB1`), save that the last two letters before a number may be swapped (`sampel3`, `sample3`).
  - `O` for a zero, and `l` or `I` for a one, beside a digit and in no word, is a slip each: `RNA-O12` may mean `RNA-012`, never the other way. An `O` with one digit behind it and none before it is a letter (`O2`).
  - What is compared: the labels and names of datasets, experiments and artifacts, the numbered names, the labels of selections, and record IDs. Where what stands before a `/` is a dataset's name or label as it is, or `Dataset-N`, records are looked for in that dataset alone. Otherwise the dataset before `/` may hold slips too; this is tried at up to three `/` before which such a dataset is found. A stretch goes along with a record that has those positions; a record that has not is left out.
  - Order: the fewest slips first; then labels, names, numbered names and record IDs; things newest first; records of the newest dataset first, each dataset's in its own order. At most 20 of them are tried: what `resolve` does not find for the reader is left out, and `shared` says the same as in `matches`.
  - Bounds: nothing for a mention of more than 100 characters, and no record whose ID has more bytes than four times those of the mention's characters and 64. Records are not looked through in a project of more than 1,000,000, nor where more than 10,000 would have to be compared, nor for longer than about a second. Then none of them is offered, never a part of them; things still are, unless the time ran out over them.

`GET /workspace/projects/{project}/resources?kind=<dataset|record|experiment|artifact|selection>` is `workspace.list`: `{lineage, rev, total, items, next}`, one page of the list.

- **Pages.** `limit` is 100 unless asked, at most 1,000. `next` is what to send as `after` for the next page, and null on the last. `total` counts the whole list.
- **Order.** Records come in their dataset's order, and `after` is a position, so a page can start anywhere. Datasets, experiments, artifacts and frozen selections come in the order they were made, and `after` is an ID, or for a selection its number in that order. Neither is ever another's, so what is written between two pages is on a later page or on none, and nothing comes twice. If `lineage` changes between two pages, the client starts again.
- **Within.** `kind=record` needs `dataset=<id>`; `kind=artifact` takes `experiment=<id>`.
- A listed record has its length and not its sequence, which `resource` gives: a page of long records is not read out to be listed.

`GET /workspace/projects/{project}/structure?ref=<reference>[&of=<record reference>]` is what a viewer needs of a structure file, and needs the rights of `workspace.get`. `ref` is an artifact; a file that is only in the folder is not read, since files do not resolve yet. Its suffix says what it is: `.dbn`, `.ct` and `.bpseq` a secondary structure, `.pdb`, `.ent`, `.cif` and `.mmcif` a model. The answer, `{kind, lineage, rev, ref, record, notes, …}`, is of the first entry or model; its `ref` is pinned to the hash of the bytes that were read, and `notes` says where they are not the registered ones; of a version that is `gone` it says nothing of that, since a window says itself that it shows the file as it is now. `state`, and `record_state` for `of`, are those of the references asked: `gone` where one names another version than the answer's. A file with a hard link is not read, and two files are read at a time. `of` is a record of the project, compared by its sequence: for a secondary structure in `matches`, and for a model in `map`, a proposal (`by: "proposed"`) that no person has confirmed and that is not stored. A file that is missing or may not be read is `404`, one that cannot be used `422` with a sentence that says why. It is closed to session tokens.

## v1 routes as commands (section 3)

Every v1 write route becomes a command with a revision, a stream event and `authorize`. The service pins its targets when the request arrives, so the last writer wins as in v1, and `ask` resolves to deny. Its response keeps the v1 shape. On a service that does not own the project, each of these writes that arrived as `local` is forwarded to the owner, and answered with 409 `not_owner` only when the owner cannot be reached.

| v1 route | Operation | Notes |
|---|---|---|
| `POST /workspace/projects` | `projects.create` | The folder is named after the project, under the default parent. |
| `POST /workspace/projects/{id}/datasets` | `datasets.import` | A `path` outside the folder is consequential; a `filename` and `text` body is not. |
| `POST /workspace/projects/{id}/experiments` | `experiments.create`, with `artifacts.register` for each file | A file outside the folder becomes an `external` artifact. |
| `POST /jobs` with `project_id` | `jobs.submit` | Runs in the owning service, forwarded there if need be. |
| `POST /jobs` without `project_id` | none | Queued as in v1, with no run or revision. |
| `POST /jobs/{id}/cancel` | `jobs.cancel` | |
| `POST /bench/splits`, `POST /bench/metrics`, `POST /predictions` | none | They compute and store nothing. |

## Viewers (section 6; D04)

| Detected by | Viewer | Name | Rendering rule |
|---|---|---|---|
| `.py`, `.R`, `.js` | code editor | `code` | edits go through `artifacts.update` |
| `.csv`, `.tsv`, `.parquet` | data table | `table` | paged through the service; read in a subprocess with limits |
| `.md` | research document | `document` | no raw HTML and no remote images; `isd://` links become chips |
| `.png`, `.jpg`, `.jpeg`, `.svg`, `.pdf` | figure viewer | `figure` | SVG as an image, never inline in the page; PDF with scripting off |
| `.vl.json`, `.vg.json`, `.plotly.json`, or a JSON `$schema` | interactive plot | `plot` | Studio's renderer, data from the file only; no `url` data |
| `.fa`, `.fasta`, `.fna` | sequence viewer | `sequence` | |
| `.pdb`, `.mmcif`, and `.cif` with an `_atom_site` loop | 3D structure viewer | `structure-3d` | selected by `residue`; view state kept with exported figures |
| `.dbn`, `.ct`, `.bpseq` | 2D structure viewer | `structure-2d` | selected by `region` and `pair`; view state kept with exported figures |
| `.npy`, `.npz`, `.safetensors` | numerical inspector | `numbers` | header, shape, dtype and statistics only, in a subprocess with memory and time limits; never unpickled |
| `.html` | sandboxed custom view | `page` | a frame from a separate custom-protocol origin with its own CSP (`default-src 'none'`, inline scripts only, `connect-src 'none'`), `sandbox="allow-scripts"` only, no Tauri IPC or network |
| `.ipynb` | notebook viewer (P1) | `notebook` | outputs rendered as the types above |
| anything else | file details | `details` | |

The name is the `viewer` of a tab and the one that `workspace.open` takes. It also takes `default`, the one that the window picks by the rules above.

## MCP tools (section 9; C03)

| MCP tool | Operations | v1 tool it replaces |
|---|---|---|
| `workspace_describe` | project, grants, protocol version | `capabilities` |
| `workspace_resolve`, `workspace_get`, `workspace_list` | read | |
| `workspace_state`, `workspace_changes` | read state and revisions | |
| `workspace_open`, `workspace_close`, `workspace_focus`, `workspace_highlight`, `workspace_select`, `workspace_label` | view, bounded as in section 5; write | |
| `workspace_command` | status of a pending command | |
| `artifacts_register`, `artifacts_create`, `artifacts_update`, `artifacts_restore`, `artifacts_remove` | write, consequential | |
| `artifacts_export` | consequential | `export_result` |
| `artifacts_provenance`, `artifacts_record_evidence` | read a run, add session notes | |
| `datasets_import` | write; consequential when the source is outside the folder | |
| `experiments_create` | write | |
| `jobs_submit` | consequential | `predict`, `interpret`, `train` |
| `jobs_status`, `jobs_result`, `jobs_logs`, `jobs_list` | read | `job_status`, `job_result` |
| `jobs_cancel` | write | none; v1 MCP cannot cancel |
| `permission_prompt` | none; Claude Code's permission prompt tool, used only through `--permission-prompt-tool` (ADR 0002) | |

## What changed in the folder during a turn (C06; ADR 0021)

A session's event stream and log carry it, not the workspace's routes: one `notice` with `code: "turn-files"` for each turn that ended, with `looked`, `files`, `more_files` and `other_sessions` ([ADR 0021](../adr/0021-a-turn-says-what-changed-in-the-folder.md)). Each reference in `files` is one that a `files.changed` revision of the watcher's has.

## Constraints carried into the issues

- **B01 to B09 (the interface):** The context tray shows one chip per attachment and nothing that is not sent. While the session holds `workspace.view`, the view chip is attached and has no remove button, since the session's switch decides it, and the selection chip is attached by default to one message: what is still selected after the person presses Send is offered, not attached again. The view chip shows the person's tabs: those the person opened, and those another actor opened that have since been visited (ADR section 5). Reference states use the words of ADR section 1: current, stale, gone, missing, unresolved. Agent marks are drawn apart from the person's selection and can be dismissed. Highlights and marks badge a resource and never switch or scroll the visible tab. Background tabs show which session opened them. "Follow the agent" names one session and is off by default; a focus request from any other session appears only as a suggestion. A watcher revision's `observed_actor` reads "probably", never as certain. Restore, including of deleted files and archived artifacts, is offered only where `artifacts.restore` can succeed, and nothing is presented as undoing commands, jobs or network calls.
- **B05, B09, D04 (structures):** The sequence tracks, the 2D drawing and the 3D model share one selection through the position map. An exported figure reopens from its stored view state.
- **C02:** Build the steps below. The browser fixture (`apps/desktop/src/fixture/runtime.ts`) emulates commands, the stream and Tauri events. The stream gets its own client in the shell, since the request client has a 180-second total timeout. `changes` and the SSE route are `async`. `refuse_cross_origin` is rewritten as pure ASGI middleware, like `RequireSecret`, before streams are added. The shell's action allowlist gains commands, `changes` and file bytes. The state channel and `state_after` are filtered by grants, and a withdrawn grant reaches open streams at once. In `open` a session gets the person's tabs only with `workspace.view`, its own tabs always, and never a tab that another actor opened and the person has not visited (ADR section 5).
- **C03:** External sessions, and the workspace tools for hosts outside Studio.
- **C04:** Preparation outside the serialized section, and reconciliation of renamed files at open. The snapshot store's size cap. Forwarding of v1 writes from a service that does not own the project.
- **C05:** Marks, background tabs and their cap (eight unvisited tabs per session for now), `follow_agent` and its pause, freezing a selection, and translation between `region` and `residue` through position maps.
- **C06:** Ignore `.isd/`, `.git/`, virtual environments and gitignore-style patterns. One `files.changed` revision per debounce window, with a capped list of paths. Hash lazily, comparing size and modification time first.
- **C07:** Recovery of a replaced or deleted `.isd/` from a copy kept outside it, for example periodic backups of `studio.sqlite3` and the snapshot store in the data directory. Restores reuse `artifacts.restore`.
- **D04:** Inspectors memory-map `.npy`, refuse object dtypes, and cap header and decompressed sizes; the cost of shipping NumPy and pyarrow. The custom-view origin: add `frame-src` for its scheme and `img-src 'self' blob:` to the main CSP, limit IPC capabilities to the main window, and test that a view cannot reach `ipc.localhost`, the service port or the network. Markdown images and Vega or Plotly `url` data fetch nothing remote.
- **F02:** The default policy for `local`; token lifetime and renewal; external sessions; grant changes accepted only from the person.
- **F03:** Read isolation of the data directory's `run/` (service secret, token files, MCP configuration files) and write protection of `.isd/`, per runtime and platform.
- **F04:** Budgets through `allow(limits)`. How long an agent's tool call waits for an approval before it returns `pending_approval`, which ADR 0002's limits for Codex and Claude Code follow.
- **F05:** Which values the rendered attachments may inline, and how the panel shows them.

## What C02 should build first

1. The package `src/isd_workspace_protocol/` with the protocol models (`ResourceRef` and its parser with the shared test vectors, `WorkspaceState`, `WorkspaceView`, `Command`, `Result`, `Revision`, and v1's resource shapes), the JSON Schema export, the TypeScript generation and the CI drift check. `pyproject.toml` lists it beside `isd_studio` in `[tool.uv.build-backend] module-name`, where A04 adds `isd_agent_bridge` with its package, and names `pydantic` in the `runtime` and `mcp` extras, which already bring it through FastAPI and `mcp`. `uv build --no-sources` produces one wheel holding every package listed there, and the Python distribution check confirms that each is in it, from the wheel's file list, since the package cannot be imported without an extra. A test checks that the package imports nothing from `isd_studio` or `isd_agent_bridge`, and that importing `isd_studio.client` and `isd_studio.cli` does not import it. The browser fixture typed against the generated types.
2. The package `src/isd_studio/workspace/` with v1's module moved into it. The registry (installation ID, integer high-water mark), `.isd/project.json`, the owner lock, the project store in WAL mode, except on network file systems that Studio recognises, with replacement detection, folder identity (copies, restores, lineage), `projects.open`, `.locate` and `.forget`. The warning for cloud-synced and network folders, its detection, and the SQLite settings that reduce the risk: the checkpoint with truncation when the owner closes a project, and a rollback journal on network file systems that Studio recognises. Lazy migration of v1 projects, with the v1 routes served from the new store as commands, and job results kept in runs.
3. The read operations (`resolve`, `get`, `list`, `state`), the revision log, the `changes` and `state_after` long-polls and the SSE endpoint with heartbeats, with the shell's stream relay. The only writes are migration, the view operations and the `projects.*` registrations.
4. The desktop secret and the mapping from credentials to actors; session tokens minted by the service; the read-only `workspace_*` MCP tools in v2 mode.

Write operations (C04), the watcher (C06) and snapshots (C07) come after.

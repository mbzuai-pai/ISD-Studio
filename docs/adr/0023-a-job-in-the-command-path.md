# ADR 0023: A job in the command path

- **Status:** Accepted
- **Date:** 2027-01-01
- **Issue:** C03 (#118)
- **Related:** [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 4 (`jobs.submit`, `jobs.cancel`); [ADR 0014](0014-a-resumed-session-is-found-by-its-conversation.md); [ADR 0010](0010-another-session-is-not-shown-a-commands-result.md)
- **Supersedes:** texts of three accepted records. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 3: "A write or consequential command lists in `targets` every resource it changes or depends on, pinned: content by `sha256:`, state by `r<N>.<lineage>`, a new path by `absent`." A job, which has no version, is listed without one (point 1).
  - [ADR 0003](0003-workspace-protocol.md), section 3: "An unpinned target is `invalid`, except on a v1 route, which carries no pins: there the service pins each target at the version current when the request arrives, so the last writer wins as in v1, and records that the service made the pins." The same, but for a job (point 1).
  - [ADR 0003](0003-workspace-protocol.md), section 3: "A command is prepared outside the project's serialized section (parsing, copying to a temporary file, hashing), then applied in one short transaction that appends one revision." The same, but that `jobs.cancel` is carried out before it is applied, and that a cancel which changes nothing appends no revision (point 3).
  - [ADR 0003](0003-workspace-protocol.md), section 3: "View operations change `state_rev`, not the revision, and neither they nor `jobs.cancel` wait behind writes." The same, but where point 3 says that a cancel does wait.
  - [ADR 0003](0003-workspace-protocol.md), section 4: "Job status changes (queued, running, finished) are revisions, and progress is a signal. This replaces the desktop's polling." In their place: "Submitting a job and its end are revisions, and progress is a signal. Its start makes none: it changes nothing in the project that could be undone or collide. Whoever shows running jobs reads the queue's status."
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 5: "It never writes or deletes outside the folder on the word of `.isd/`, for any actor (an export's destination comes with the command), and an `external` file (ADR 0003, section 2) is read for `person` and `local` only, so that nothing from outside the folder reaches an agent session that way." The same, but that a job of an agent's reads the probe that point 7 names.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), "Consequences": "An agent session reads nothing of another project through Studio and no file from outside its project's folder, an `external` file of version 1 included." The same, but for what point 7 names.
  - [ADR 0010](0010-another-session-is-not-shown-a-commands-result.md), "Supersedes", the row that it put in the table of "Error codes and HTTP statuses (section 3)":
    ```text
    | `invalid` | bad arguments, unknown operation, an unpinned target, a reused ID with a different body, a session's reuse of another sender's ID, with any body, a reference outside the folder | 422 |
    ```
    In its place:
    ```text
    | `invalid` | bad arguments, unknown operation, an unpinned target other than a job, a job named with a version, a reused ID with a different body, a session's reuse of another sender's ID, with any body, a reference outside the folder | 422 |
    ```

## Context

- `jobs.submit` and `jobs.cancel` are the first commands whose effect is outside the project's store: the job queue is a database of its own in the data folder, shared by every project.
- A job's reference has no version (ADR 0003, section 1), and section 3 wants every target pinned.
- No record says what happens to a job when its session ends or its project goes away, or what the history shows when it ends.

## Decision

1. **A job is named without a version, and no other kind is.** A command lists in `targets` each job that it changes or depends on, as `isd://<uuid>/job/<n>`: `jobs.cancel` its job, and `jobs.submit` of `bench.compare` the jobs it compares, at most 1,000. A job's reference with a `?v=` is `invalid`: a job has no versions, so there is nothing for the pin to be checked against. It is refused as the command is read, with that as the reason (422).
2. **A job's end makes one revision**, `jobs.finish` by `studio`, however it ends: succeeded, failed, cancelled, or interrupted, which the queue records as failed. It lists the job, its run and what the job registered, and the run lists the same as its outputs. A job that saves an experiment makes this one revision and no second; it can then be read a moment before the queue says that the job ended. A job that a service left unended gets it once, when an owner next has its project open. Only a job that `jobs.submit` queued gets this revision; a job of version 1 that was migrated has a run and none.
3. **`jobs.cancel` names one job and is carried out before it is stored.** What the gate and a retry need is only read, the queue cancels, and the command is then stored, with its revision where there was something left to cancel. Where the project's other writes hold it up for more than a moment, the answer is `applied` with a null `rev`, and the service that owns the project stores it later, once; the same ID sent again gives what is stored by then. A cancel by version 1's route does not wait for the project at all: it is stored later. A cancel of a job that has ended is `applied`, with the job in `refs`, no error and no revision, as the person's second press is. A cancel that the queue cannot write is 503, and the job is not cancelled. A cancel does still wait, or fail, in four cases:
   - One that the person is asked about: its question and the person's yes are each stored through the project's writes. It is carried out as the yes is stored, with its revision, whether or not the job has ended meanwhile.
   - Once another write has taken 15 seconds, every request of the project is answered 503, the cancel with them, and the job runs on.
   - With the project's folder away it is 404.
   - In a folder whose store is read under a rollback journal, as on a network, it waits for the write that is going.
4. **One command ID, one job.** With a job the queue keeps its project, the command's ID, what was sent and by whom; there is one job for each project and command ID. The worker gets the job only once the command is stored and its run is written. Where the command cannot be stored, the row is removed; where the run cannot be written, the job ends as failed; where the row cannot be written either, as on a full disk, the service ends the job as failed once it can. A service that is killed in between leaves a job that never started, which the next start records as interrupted. Killed before the command was stored, the same command sent again takes that row up and runs it once. Killed after, the command is answered as applied and the job is not run, as a job that waits when version 1 stops is not; it gets a failed run. The replayed `applied` does not say so: one has to look at the job. The same ID with another body is `invalid`, and so it is from another session (ADR 0010); that holds of a cancel too, so one ID cancels one job. A job that ends while the queue cannot be written, as on a full disk, stays with the worker until it can be, and the jobs behind it wait. A job whose turn comes then is not started before the queue says that it runs. Where the service stops first, these are recorded as interrupted, and what the ended one had computed is lost. Progress that cannot be written is dropped.
5. **A job runs on when its session ends, and when the turn that asked for it is stopped. Stop does not cancel jobs.** The job was allowed when it was submitted. The person can cancel it. So can the session that submitted it, which after a resume is the same one (ADR 0014), as its preset allows; any other session only with the person's yes. A command that still waits becomes void, as before.
6. **A project that goes away under a job** (forgotten, moved, replaced, restored or taken over) does not cancel it. A job reads and writes only the project in which it was submitted, known by its UUID. A job that still waits when that project cannot be had ends as failed without running. A job that succeeds and cannot record it there stays succeeded and not yet recorded, and is tried again with growing pauses. It becomes failed, saying why, only where the project is gone for good, forgotten or replaced by another; what it computed stays with the job in the data folder. A run that was left open is ended from the queue when the project is next opened.
7. **Files.** Nothing of a file that the project names is opened before the gate has decided. A probe is read, by the command and again by its job, only from an ordinary file with one name, no larger than 256 MiB, which is none of Studio's databases; a pipe is not waited for. A probe outside the project folder is applied for an agent only where a run of this project made it and it lies in Studio's folder of that project's probes. The job reads it for the project; the agent is given what the job answers, not the file. Any other external file is refused to an agent as `invalid`. The person and `local` are as before.

## Consequences

- A person may expect Stop to end the jobs that a turn started. It does not, and the window has to say so where it matters.
- Nothing limits the queue. A session with a grant can fill it, there is one worker, and the person's jobs wait behind. Open for F04 (#142).
- A folder that is copied while a job runs keeps, in the copy, a run that says `running`.
- These commands reach projects in folders only, so the released app is as it was until #173.
- Nothing yet shows the person a command that waits; ADR 0002, section 8, decides how it will.

## Alternatives

- **`jobs.cancel` with the job in its arguments only.** The question to the person and the revision would not name what is changed.
- **A revision only where a job saves something.** Nobody who reads the changes would learn that a prediction had ended.
- **A revision when a job starts.** It would record a change that nothing could undo or collide with.
- **Cancel a session's jobs with the session.** Closing a session would throw away hours of training that the person allowed.
- **Queue the row after the command is stored.** A stop between the two leaves a command that says applied, and no job.

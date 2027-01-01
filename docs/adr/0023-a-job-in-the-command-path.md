# ADR 0023: A job in the command path

- **Status:** Proposed
- **Date:** 2027-01-01
- **Issue:** C03 (#118)
- **Related:** [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 4 (`jobs.submit`, `jobs.cancel`); [ADR 0014](0014-a-resumed-session-is-found-by-its-conversation.md); [ADR 0010](0010-another-session-is-not-shown-a-commands-result.md)
- **Supersedes:** three texts of one accepted record. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 3: "A write or consequential command lists in `targets` every resource it changes or depends on, pinned: content by `sha256:`, state by `r<N>.<lineage>`, a new path by `absent`." A job, which has no version, is listed without one (point 1).
  - [ADR 0003](0003-workspace-protocol.md), section 3: "An unpinned target is `invalid`, except on a v1 route, which carries no pins: there the service pins each target at the version current when the request arrives, so the last writer wins as in v1, and records that the service made the pins." The same, but for a job (point 1).
  - [ADR 0003](0003-workspace-protocol.md), section 3: "A command is prepared outside the project's serialized section (parsing, copying to a temporary file, hashing), then applied in one short transaction that appends one revision." The same, but that a cancel which changes nothing appends none (point 3).

## Context

- `jobs.submit` and `jobs.cancel` are the first commands whose effect is outside the project's store: the job queue is a database of its own in the data folder, shared by every project.
- A job's reference has no version (ADR 0003, section 1), and section 3 wants every target pinned.
- No record says what happens to a job when its session ends or its project goes away, or what the history shows when it ends.

## Decision

1. **A job is named without a version, and no other kind is.** A command lists in `targets` each job that it changes or depends on, as `isd://<uuid>/job/<n>`: `jobs.cancel` its job, and `jobs.submit` of `bench.compare` the jobs it compares. A job's reference with a `?v=` is `invalid`: a job has no versions, so there is nothing for the pin to be checked against. It is refused as the command is read, with that as the reason (422).
2. **A job's end makes one revision**, `jobs.finish` by `studio`, however it ends: succeeded, failed, cancelled, or interrupted, which the queue records as failed. It lists the job, its run and what the job registered. A job that saves an experiment makes this one revision and no second; it can then be read a moment before the queue says that the job ended. A job that a service left unended gets it once, when an owner next has its project open. Only a job that `jobs.submit` queued has a run and this revision.
3. **A cancel that comes too late.** `jobs.cancel` of a job that has ended is `applied`, with the job in `refs`, no error and no revision (`rev` is null), as the person's second press is. A cancel that the person was asked about and allows is recorded with its revision, whether or not the job has ended meanwhile.
4. **One command ID, one job.** With a job the queue keeps its project, the command's ID, what was sent and by whom; there is one job for each project and command ID. The worker gets the job only once the command is stored and its run is written. Where the command cannot be stored, the row is removed; where the run cannot be written, the job ends as failed. A service that is killed in between leaves a job that never started, which the next start records as interrupted. Killed before the command was stored, the same command sent again takes that row up and runs it once; killed after, the command is answered as applied and the job is not run. The same ID with another body is `invalid`, and so it is from another session (ADR 0010).
5. **A job runs on when its session ends, and when the turn that asked for it is stopped. Stop does not cancel jobs.** The job was allowed when it was submitted. The person can cancel it. So can the session that submitted it, which after a resume is the same one (ADR 0014), as its preset allows; any other session only with the person's yes. A command that still waits becomes void, as before.
6. **A project that goes away under a job** (forgotten, moved, replaced, restored or taken over) does not cancel it. A job reads and writes only the project in which it was submitted, known by its UUID. A job that succeeds and cannot record it there is recorded as failed, saying why, and what it computed stays with the job in the data folder. A run that was left open is ended from the queue when the project is next opened.

## Consequences

- A person may expect Stop to end the jobs that a turn started. It does not, and the window has to say so where it matters.
- Nothing limits the queue. A session with a grant can fill it, there is one worker, and the person's jobs wait behind. Open for F04 (#142).
- These commands reach projects in folders only, so the released app is as it was until #173.
- Nothing yet shows the person a command that waits; ADR 0002, section 8, decides how it will.

## Alternatives

- **`jobs.cancel` with the job in its arguments only.** The question to the person and the revision would not name what is changed.
- **A revision only where a job saves something.** Nobody who reads the changes would learn that a prediction had ended.
- **Cancel a session's jobs with the session.** Closing a session would throw away hours of training that the person allowed.
- **Queue the row after the command is stored.** A stop between the two leaves a command that says applied, and no job.

# Local jobs

The local runtime queues scientific operations one at a time. Inspect `GET /devices` to see CPU and the accelerators reported by the optional provider's installed PyTorch. An explicit unavailable device produces an error. The `auto` setting prefers CUDA, then MPS, then CPU.

Submit a job to `POST /jobs`. For example, after installing the provider, send `{"operation":"runtime.check_device","device":"auto","parameters":{}}`. This diagnostic multiplies a small matrix on the selected device and returns its values and PyTorch version. Use the returned integer ID with `GET /jobs/{id}` or `POST /jobs/{id}/cancel`. Poll until status is `succeeded`, `failed` or `cancelled`. Only successful jobs have results.

A job records its operation, parameters, selected device, progress, status, result or error in the Studio data directory. Pass a workspace project ID to associate a run; `GET /jobs?project_id=1` lists that project's runs, newest first. History survives a restart. A runtime that discovers an unfinished job from a dead owner records the interruption as a failure.

## Jobs of a project in a folder

Only a [preview](workspace-preview.md) has such projects. There a job is asked for as a command, `jobs.submit`, and cancelled by `jobs.cancel` ([ADR 0023](../adr/0023-a-job-in-the-command-path.md)); `POST /jobs` with such a project, and version 1.0's cancel, are turned into these. `job_commands.py` holds both.

- The command names what the job reads in `targets`, pinned: the dataset, the probe or the jobs that its parameters use, and nothing else. A command names at most 1,000 jobs.
- The queue holds the job until the command is stored. The run record is then written in `.isd/runs/`, and the worker gets the job.
- A job's end is written in its run and makes one revision, `jobs.finish`. A job that succeeds and cannot be recorded stays `succeeded` and is tried again with growing pauses; it becomes `failed` only where its project was forgotten or replaced.
- A cancel does not wait for the project's other writes. Where the project cannot be had at once, the queue keeps what is to be stored, and the owner stores it later.
- A probe's file is opened only once the command is allowed, and again by the job (`probe_files.py`). An agent applies a probe from outside the project folder only where a run of the project made it.
- A queue database that is busy or broken gives a command 503 `unavailable`.

Preview only: `models.apply_probe` on a probe whose file is gone, changed, not a probe or not to be read is refused as it is asked (409 or 422). Without a preview it is accepted and the job fails, as before.

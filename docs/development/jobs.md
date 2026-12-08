# Local jobs

The local runtime queues scientific operations one at a time. Inspect `GET /devices` to see CPU and the accelerators reported by the optional provider's installed PyTorch. An explicit unavailable device produces an error. The `auto` setting prefers CUDA, then MPS, then CPU.

Submit a job to `POST /jobs`. For example, after installing the provider, send `{"operation":"runtime.check_device","device":"auto","parameters":{}}`. This diagnostic multiplies a small matrix on the selected device and returns its values and PyTorch version. Use the returned integer ID with `GET /jobs/{id}` or `POST /jobs/{id}/cancel`. Poll until status is `succeeded`, `failed` or `cancelled`. Only successful jobs have results.

A job records its operation, parameters, selected device, progress, status, result or error in the Studio data directory. Pass a workspace project ID to associate a run; `GET /jobs?project_id=1` lists that project's runs, newest first. History survives a restart. A runtime that discovers an unfinished job from a dead owner records the interruption as a failure.

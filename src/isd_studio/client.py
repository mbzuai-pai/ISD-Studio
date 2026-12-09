"""Synchronous client for a local ISD Studio runtime."""

import http.client
import json
import time
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlencode, urlsplit

from isd_studio.core.provider import JsonValue

DEFAULT_URL = "http://127.0.0.1:8765"


class StudioError(RuntimeError):
    """The local service could not complete the requested operation."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


class StudioClient:
    def __init__(self, url: str = DEFAULT_URL, *, timeout: float = 30) -> None:
        location = urlsplit(url)
        if (
            location.scheme != "http"
            or location.hostname not in {"127.0.0.1", "localhost"}
            or location.username is not None
            or location.password is not None
            or location.path not in {"", "/"}
            or location.query
            or location.fragment
        ):
            raise ValueError("Use a loopback URL such as http://127.0.0.1:8765.")
        if location.port == 0 or timeout <= 0:
            raise ValueError(
                "Choose a listening port and a positive connection timeout."
            )
        self.port = location.port or 80
        self.timeout = timeout

    def _request(self, method: str, path: str, payload: object | None = None) -> bytes:
        # A direct loopback connection uses neither HTTP proxies nor redirects.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            data = (
                None
                if payload is None
                else json.dumps(payload, allow_nan=False).encode()
            )
            headers = {} if data is None else {"Content-Type": "application/json"}
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            raw = response.read()
            if not 200 <= response.status < 300:
                try:
                    detail = json.loads(raw)["detail"]
                except (ValueError, KeyError, TypeError):
                    detail = response.reason
                raise StudioError(f"HTTP {response.status}: {detail}", response.status)
            return raw
        except (OSError, http.client.HTTPException) as exc:
            raise StudioError(
                f"Cannot reach Studio at 127.0.0.1:{self.port}: {exc}"
            ) from exc
        finally:
            conn.close()

    def _object(
        self, method: str, path: str, payload: object | None = None
    ) -> dict[str, Any]:
        return cast(dict[str, Any], json.loads(self._request(method, path, payload)))

    def operations(self) -> list[str]:
        return cast(list[str], self._object("GET", "/operations")["operations"])

    def models(self) -> dict[str, Any]:
        return self._object("GET", "/models")

    def workflows(
        self, model: str = "10M-Alpha", seed: int | None = None
    ) -> dict[str, Any]:
        """The five prediction workflows for a model: head, seeds, limits, readiness."""
        query = {"model": model, **({} if seed is None else {"seed": seed})}
        return self._object("GET", f"/models/workflows?{urlencode(query)}")

    def heads(
        self,
        *,
        model: str | None = None,
        task: str | None = None,
        seed: int | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> dict[str, Any]:
        """A page of the released head catalog, with each head's readiness."""
        query = {
            key: value
            for key, value in {
                "model": model,
                "task": task,
                "seed": seed,
                "offset": offset,
                "limit": limit,
            }.items()
            if value is not None
        }
        return self._object("GET", f"/models/heads?{urlencode(query)}")

    def atlas(self) -> dict[str, Any]:
        return self._object("GET", "/atlas")

    def create_project(self, name: str) -> dict[str, Any]:
        return self._object("POST", "/workspace/projects", {"name": name})

    def project(self, project_id: int) -> dict[str, Any]:
        return self._object("GET", f"/workspace/projects/{project_id}")

    def import_dataset(
        self,
        project_id: int,
        path: str | Path,
        *,
        id_column: str = "id",
        sequence_column: str = "sequence",
        target_column: str | None = None,
        group_column: str | None = None,
        split_column: str | None = None,
    ) -> dict[str, Any]:
        source = Path(path)
        return self._object(
            "POST",
            f"/workspace/projects/{project_id}/datasets",
            {
                "filename": source.name,
                "text": source.read_text(encoding="utf-8-sig"),
                "id_column": id_column,
                "sequence_column": sequence_column,
                "target_column": target_column,
                "group_column": group_column,
                "split_column": split_column,
            },
        )

    def records(
        self,
        project_id: int,
        dataset_id: int,
        *,
        offset: int = 0,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        if offset < 0 or (limit is not None and limit < 0):
            raise ValueError("Record offset and limit must be nonnegative.")
        rows: list[dict[str, Any]] = []
        while limit is None or len(rows) < limit:
            count = 1000 if limit is None else min(1000, limit - len(rows))
            route = f"/workspace/projects/{project_id}/datasets/{dataset_id}/records?offset={offset + len(rows)}&limit={count}"
            batch = json.loads(self._request("GET", route))
            rows.extend(batch)
            if len(batch) < count:
                break
        return rows

    def submit(
        self,
        operation: str,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self._object(
            "POST",
            "/jobs",
            {
                "operation": operation,
                "parameters": parameters,
                "project_id": project_id,
                "device": device,
            },
        )

    def predict(
        self,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "models.predict", parameters, project_id=project_id, device=device
        )

    def interpret(
        self,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "atlas.inspect", parameters, project_id=project_id, device=device
        )

    def train(
        self, parameters: dict[str, Any], *, project_id: int, device: str = "auto"
    ) -> dict[str, Any]:
        return self.submit(
            "models.train_probe", parameters, project_id=project_id, device=device
        )

    def job(self, job_id: int) -> dict[str, Any]:
        return self._object("GET", f"/jobs/{job_id}")

    def jobs(self, project_id: int | None = None) -> list[dict[str, Any]]:
        path = "/jobs" if project_id is None else f"/jobs?project_id={project_id}"
        return cast(list[dict[str, Any]], json.loads(self._request("GET", path)))

    def cancel(self, job_id: int) -> dict[str, Any]:
        return self._object("POST", f"/jobs/{job_id}/cancel")

    def wait(
        self, job_id: int, *, timeout: float = 600, poll_interval: float = 0.25
    ) -> dict[str, Any]:
        if timeout < 0 or poll_interval <= 0:
            raise ValueError("Timeout must be nonnegative and poll interval positive.")
        deadline = time.monotonic() + timeout
        while True:
            job = self.job(job_id)
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                return job
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(
                    f"Job {job_id} is still {job['status']}. Use its ID to resume polling."
                )
            time.sleep(min(poll_interval, remaining))

    def result(self, job_id: int) -> JsonValue:
        job = self.job(job_id)
        if job["status"] != "succeeded":
            raise StudioError(
                f"Job {job_id} is {job['status']}: {job.get('error') or job.get('message') or 'no result yet'}"
            )
        return cast(JsonValue, job["result"])

    def export(self, job_id: int, destination: str | Path) -> Path:
        path = Path(destination)
        text = json.dumps(
            self.result(job_id), indent=2, ensure_ascii=False, allow_nan=False
        )
        path.write_text(text + "\n", encoding="utf-8")
        return path

    def probe(self, project_id: int, artifact_id: int) -> dict[str, Any]:
        return self._object("GET", f"/bench/projects/{project_id}/probes/{artifact_id}")

    def apply_probe(
        self,
        project_id: int,
        artifact_id: int,
        records: list[dict[str, Any]],
        *,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "models.apply_probe",
            {
                "artifact_id": artifact_id,
                "records": [
                    {"id": r["id"], "sequence": r["sequence"]} for r in records
                ],
            },
            project_id=project_id,
            device=device,
        )

    def download_report(
        self, project_id: int, artifact_id: int, destination: str | Path
    ) -> Path:
        path = Path(destination)
        raw = self._request(
            "GET", f"/bench/projects/{project_id}/reports/{artifact_id}"
        )
        path.write_bytes(raw)
        return path
